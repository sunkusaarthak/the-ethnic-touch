package repository

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"ethnictouch/internal/models"
)

const tryAtHomePaymentColumns = `p.item_id, p.receipt, COALESCE(p.provider_order_id, ''),
	COALESCE(p.provider_payment_id, ''), p.amount_paise, p.price_paise, p.credit_paise, p.status`

func scanTryAtHomePayment(row *sql.Row) (models.TryAtHomePayment, error) {
	var p models.TryAtHomePayment
	err := row.Scan(&p.ItemID, &p.Receipt, &p.ProviderOrderID, &p.ProviderPaymentID,
		&p.AmountPaise, &p.PricePaise, &p.CreditPaise, &p.Status)
	return p, err
}

func (r *TryAtHomeRepository) Purchase(ctx context.Context, uid, receipt string) (models.TryAtHomePayment, error) {
	return scanTryAtHomePayment(r.db.QueryRowContext(ctx, `SELECT `+tryAtHomePaymentColumns+`
		FROM try_at_home_payments p JOIN try_at_home_items i ON i.id = p.item_id
		JOIN try_at_home_checkouts t ON t.id = i.checkout_id WHERE p.receipt = $1 AND t.uid = $2`, receipt, uid))
}

func (r *TryAtHomeRepository) PurchaseByProviderOrder(ctx context.Context, providerOrderID string) (models.TryAtHomePayment, error) {
	return scanTryAtHomePayment(r.db.QueryRowContext(ctx, `SELECT `+tryAtHomePaymentColumns+`
		FROM try_at_home_payments p WHERE p.provider_order_id = $1`, providerOrderID))
}

func (r *TryAtHomeRepository) RecordPaymentFailure(ctx context.Context, providerOrderID, paymentID string, amount int64) error {
	_, err := r.db.ExecContext(ctx, `WITH recorded AS (
		INSERT INTO try_at_home_payment_failures (provider_payment_id, receipt)
		SELECT $2, p.receipt FROM try_at_home_payments p WHERE p.provider_order_id = $1 AND amount_paise = $3
		ON CONFLICT DO NOTHING RETURNING receipt
	)
	INSERT INTO try_at_home_audit (checkout_id, item_id, actor, action, details)
	SELECT i.checkout_id, p.item_id, 'razorpay', 'payment_failed', jsonb_build_object('paymentId', $2::text)
	FROM recorded r JOIN try_at_home_payments p ON p.receipt = r.receipt
	JOIN try_at_home_items i ON i.id = p.item_id`, providerOrderID, paymentID, amount)
	return err
}

// Lock the original order before its checkout and items, so payment, refund
// and staff actions for the same order cannot change custody concurrently.
func lockTryAtHomeOriginalOrder(ctx context.Context, tx *sql.Tx, itemID int64) (string, error) {
	var orderID string
	err := tx.QueryRowContext(ctx, `SELECT o.id FROM orders o JOIN try_at_home_checkouts t ON t.order_id = o.id
		JOIN try_at_home_items i ON i.checkout_id = t.id WHERE i.id = $1 FOR UPDATE OF o`, itemID).Scan(&orderID)
	return orderID, err
}

func (r *TryAtHomeRepository) BeginPurchase(ctx context.Context, uid string, itemID int64) (models.TryAtHomePayment, error) {
	var p models.TryAtHomePayment
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return p, err
	}
	defer tx.Rollback()

	if _, err := lockTryAtHomeOriginalOrder(ctx, tx, itemID); err != nil {
		return p, err
	}
	var checkoutID, status string
	var creditItem sql.NullInt64
	var eligible bool
	err = tx.QueryRowContext(ctx, `SELECT i.checkout_id, i.status, i.price_paise, t.credit_selection_id,
		NOT t.refunded AND i.handed_over_at > NOW() - INTERVAL '48 hours' AND EXISTS (
			SELECT 1 FROM try_at_home_variants v JOIN products p ON p.id = v.product_id
			WHERE v.product_id = i.product_id AND v.colour = i.colour AND v.size = i.size AND v.enabled
				AND LOWER(TRIM(p.color)) = v.colour AND NOT COALESCE(p.is_preorder, FALSE)
		)
		FROM try_at_home_items i JOIN try_at_home_checkouts t ON t.id = i.checkout_id
		WHERE i.id = $1 AND t.uid = $2 FOR UPDATE OF i, t`, itemID, uid).
		Scan(&checkoutID, &status, &p.PricePaise, &creditItem, &eligible)
	if err != nil {
		return p, err
	}
	if !eligible {
		return p, ErrTryAtHomeUnavailable
	}
	if status == "PURCHASE_PENDING" {
		return scanTryAtHomePayment(tx.QueryRowContext(ctx, `SELECT `+tryAtHomePaymentColumns+`
			FROM try_at_home_payments p WHERE p.item_id = $1 AND p.status = 'pending'`, itemID))
	}
	if status != "DELIVERED_FOR_TRY_ON" {
		return p, ErrTryAtHomeUnavailable
	}
	p.ItemID, p.Receipt, p.Status = itemID, newTryAtHomeID("tah_buy_"), "pending"
	if !creditItem.Valid {
		p.CreditPaise = models.TryAtHomeFeePaise
		if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_checkouts SET credit_selection_id = $2 WHERE id = $1`,
			checkoutID, itemID); err != nil {
			return p, err
		}
	} else {
		var creditSettled bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM try_at_home_payments
			WHERE item_id = $1 AND status IN ('paid', 'refunded'))`, creditItem.Int64).Scan(&creditSettled)
		if err != nil {
			return p, err
		}
		if !creditSettled {
			return p, errors.New("Finish the pending Try at Home payment before buying another item.")
		}
	}
	p.AmountPaise = p.PricePaise - p.CreditPaise
	if _, err := tx.ExecContext(ctx, `INSERT INTO try_at_home_payments (receipt, item_id, price_paise, credit_paise, amount_paise)
		VALUES ($1, $2, $3, $4, $5)`, p.Receipt, itemID, p.PricePaise, p.CreditPaise, p.AmountPaise); err != nil {
		return p, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_items SET status = 'PURCHASE_PENDING' WHERE id = $1`, itemID); err != nil {
		return p, err
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, itemID, uid, "purchase_started", p); err != nil {
		return p, err
	}
	return p, tx.Commit()
}

func (r *TryAtHomeRepository) AttachPurchase(ctx context.Context, receipt, providerOrderID string) error {
	result, err := r.db.ExecContext(ctx, `UPDATE try_at_home_payments SET provider_order_id = $2
		WHERE receipt = $1 AND status = 'pending' AND (provider_order_id IS NULL OR provider_order_id = $2)`,
		receipt, providerOrderID)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return ErrTryAtHomeConflict
	}
	return nil
}

func (r *TryAtHomeRepository) RecordPurchase(ctx context.Context, receipt, paymentID string, amount int64) (string, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var itemID int64
	if err := tx.QueryRowContext(ctx, `SELECT item_id FROM try_at_home_payments WHERE receipt = $1`, receipt).Scan(&itemID); err != nil {
		return "", err
	}
	orderID, err := lockTryAtHomeOriginalOrder(ctx, tx, itemID)
	if err != nil {
		return "", err
	}
	p, err := scanTryAtHomePayment(tx.QueryRowContext(ctx, `SELECT `+tryAtHomePaymentColumns+`
		FROM try_at_home_payments p WHERE p.receipt = $1 FOR UPDATE`, receipt))
	if err != nil {
		return "", err
	}
	if amount != p.AmountPaise || p.ProviderPaymentID != "" && p.ProviderPaymentID != paymentID {
		return "", ErrTryAtHomeConflict
	}
	if p.ProviderPaymentID == paymentID {
		return p.Status, nil
	}

	var checkoutID, status, productID, size string
	var refunded, liveProduct bool
	err = tx.QueryRowContext(ctx, `SELECT i.checkout_id, i.status, i.product_id, i.size, t.refunded,
		EXISTS (SELECT 1 FROM products WHERE id = i.product_id)
		FROM try_at_home_items i JOIN try_at_home_checkouts t ON t.id = i.checkout_id
		WHERE i.id = $1 FOR UPDATE OF i, t`, itemID).Scan(&checkoutID, &status, &productID, &size, &refunded, &liveProduct)
	if err != nil {
		return "", err
	}
	next := "review"
	if status == "PURCHASE_PENDING" && !refunded && p.Status == "pending" {
		saleID := p.Receipt
		_, err = tx.ExecContext(ctx, `INSERT INTO orders (id, customer_email, total_amount, discount_amt, coupon_code,
			status, created_at, razorpay_order_id, razorpay_payment_id, payment_method, checkout_type,
			shipping_name, shipping_phone, shipping_address, shipping_city, shipping_state, shipping_zip_code)
			SELECT $1, customer_email, $2, $3, '', 'delivered', $4, $5, $6, 'online', checkout_type,
			shipping_name, shipping_phone, shipping_address, shipping_city, shipping_state, shipping_zip_code
			FROM orders WHERE id = $7`, saleID, float64(amount)/100, float64(p.CreditPaise)/100,
			time.Now().UTC().Format(time.RFC3339), p.ProviderOrderID, paymentID, orderID)
		if err != nil {
			return "", err
		}
		var saleProductID any
		if liveProduct {
			saleProductID = productID
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO order_items (order_id, product_id, quantity, price_at_qty, size)
			VALUES ($1, $2, 1, $3, $4)`, saleID, saleProductID, float64(p.PricePaise)/100, size); err != nil {
			return "", err
		}
		if _, err = tx.ExecContext(ctx, `UPDATE try_at_home_items SET status = 'CONVERTED_TO_PURCHASE', sale_order_id = $2
			WHERE id = $1`, itemID, saleID); err != nil {
			return "", err
		}
		next = "paid"
	}
	if _, err = tx.ExecContext(ctx, `UPDATE try_at_home_payments SET status = $2, provider_payment_id = $3
		WHERE receipt = $1`, receipt, next, paymentID); err != nil {
		return "", err
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, itemID, "razorpay", "purchase_"+next, map[string]any{
		"paymentId": paymentID, "amountPaise": amount, "receipt": receipt,
	}); err != nil {
		return "", err
	}
	return next, tx.Commit()
}

func (r *TryAtHomeRepository) PendingPurchases(ctx context.Context) ([]models.TryAtHomePayment, error) {
	rows, err := r.db.QueryContext(ctx, `WITH due AS (
		SELECT receipt FROM try_at_home_payments WHERE status = 'pending'
			AND (last_checked_at IS NULL OR last_checked_at < NOW() - INTERVAL '60 seconds')
		ORDER BY last_checked_at NULLS FIRST, created_at LIMIT 10 FOR UPDATE SKIP LOCKED
	)
	UPDATE try_at_home_payments p SET last_checked_at = NOW() FROM due
	WHERE p.receipt = due.receipt RETURNING `+tryAtHomePaymentColumns)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var payments []models.TryAtHomePayment
	for rows.Next() {
		var p models.TryAtHomePayment
		if err := rows.Scan(&p.ItemID, &p.Receipt, &p.ProviderOrderID, &p.ProviderPaymentID, &p.AmountPaise,
			&p.PricePaise, &p.CreditPaise, &p.Status); err != nil {
			return nil, err
		}
		payments = append(payments, p)
	}
	return payments, rows.Err()
}

func (r *TryAtHomeRepository) ClosePurchase(ctx context.Context, payment models.TryAtHomePayment, expiredOnly bool) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := lockTryAtHomeOriginalOrder(ctx, tx, payment.ItemID); err != nil {
		return err
	}
	var checkoutID, status string
	var expired bool
	err = tx.QueryRowContext(ctx, `SELECT i.checkout_id, p.status,
		i.handed_over_at <= NOW() - INTERVAL '48 hours' OR t.refunded
		FROM try_at_home_payments p JOIN try_at_home_items i ON i.id = p.item_id
		JOIN try_at_home_checkouts t ON t.id = i.checkout_id
		WHERE p.receipt = $1 AND COALESCE(p.provider_order_id, '') = $2 FOR UPDATE OF p, i, t`,
		payment.Receipt, payment.ProviderOrderID).Scan(&checkoutID, &status, &expired)
	if err != nil {
		return err
	}
	if status != "pending" || expiredOnly && !expired {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_payments SET status = 'closed' WHERE receipt = $1`,
		payment.Receipt); err != nil {
		return err
	}
	next := "DELIVERED_FOR_TRY_ON"
	if expired {
		next = "EXPIRED"
	}
	if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_items SET status = $2 WHERE id = $1 AND status = 'PURCHASE_PENDING'`,
		payment.ItemID, next); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_checkouts SET credit_selection_id = NULL
		WHERE id = $1 AND credit_selection_id = $2`, checkoutID, payment.ItemID); err != nil {
		return err
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, payment.ItemID, "system", "payment_closed",
		map[string]string{"receipt": payment.Receipt}); err != nil {
		return err
	}
	return tx.Commit()
}

func (r *TryAtHomeRepository) Refund(ctx context.Context, refundID, paymentID string, amount int64) (bool, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var checkoutID string
	var itemID int64
	err = tx.QueryRowContext(ctx, `SELECT t.id, 0::bigint FROM try_at_home_checkouts t JOIN orders o ON o.id = t.order_id
		WHERE o.razorpay_payment_id = $1 FOR UPDATE OF o`, paymentID).Scan(&checkoutID, &itemID)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, `SELECT i.checkout_id, i.id FROM try_at_home_items i
			JOIN try_at_home_payments p ON p.item_id = i.id WHERE p.provider_payment_id = $1`,
			paymentID).Scan(&checkoutID, &itemID)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		if err == nil {
			_, err = lockTryAtHomeOriginalOrder(ctx, tx, itemID)
		}
	}
	if err != nil {
		return false, err
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO try_at_home_refunds
		(provider_refund_id, checkout_id, item_id, provider_payment_id, amount_paise)
		VALUES ($1, $2, NULLIF($3, 0), $4, $5) ON CONFLICT DO NOTHING`, refundID, checkoutID, itemID, paymentID, amount)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	if err != nil || count == 0 {
		return true, err
	}
	if itemID == 0 {
		_, err = tx.ExecContext(ctx, `UPDATE try_at_home_checkouts SET refunded = TRUE WHERE id = $1`, checkoutID)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE try_at_home_payments SET status = 'refunded'
			WHERE item_id = $1 AND amount_paise <= (SELECT SUM(amount_paise) FROM try_at_home_refunds WHERE item_id = $1)`, itemID)
	}
	if err != nil {
		return false, err
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, itemID, "razorpay", "refund_requires_reconciliation",
		map[string]any{"refundId": refundID, "amountPaise": amount}); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

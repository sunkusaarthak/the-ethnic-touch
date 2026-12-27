package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"ethnictouch/internal/models"
)

type TryAtHomeStockChange struct {
	models.TryAtHomeVariant
	Enabled  bool `json:"enabled"`
	Transfer int  `json:"transfer"`
}

func (r *TryAtHomeRepository) ChangeStock(ctx context.Context, actor string, change TryAtHomeStockChange) error {
	if change.Transfer < -10000 || change.Transfer > 10000 {
		return ErrTryAtHomeConflict
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var colour, rawSizes string
	var stock int
	var preorder bool
	err = tx.QueryRowContext(ctx, `SELECT LOWER(TRIM(COALESCE(color, ''))), COALESCE(sizes_stock, '{}'),
		COALESCE(stock, 0), COALESCE(is_preorder, FALSE) FROM products WHERE id = $1 FOR UPDATE`,
		change.ProductID).Scan(&colour, &rawSizes, &stock, &preorder)
	if err != nil {
		return err
	}
	var sizes map[string]int
	if err := json.Unmarshal([]byte(rawSizes), &sizes); err != nil {
		return err
	}
	sizeStock, hasSize := sizes[change.Size]
	if strings.TrimSpace(change.Colour) == "" || colour != change.Colour || !hasSize || preorder {
		return ErrTryAtHomeUnavailable
	}

	if _, err = tx.ExecContext(ctx, `INSERT INTO try_at_home_variants (product_id, colour, size, enabled)
		VALUES ($1, $2, $3, FALSE) ON CONFLICT DO NOTHING`, change.ProductID, change.Colour, change.Size); err != nil {
		return err
	}
	var available int
	if err := tx.QueryRowContext(ctx, `SELECT available FROM try_at_home_variants
		WHERE product_id = $1 AND colour = $2 AND size = $3 FOR UPDATE`,
		change.ProductID, change.Colour, change.Size).Scan(&available); err != nil {
		return err
	}
	if change.Transfer > stock || change.Transfer > sizeStock || available+change.Transfer < 0 {
		return ErrTryAtHomeUnavailable
	}
	if change.Transfer != 0 {
		sizes[change.Size] = sizeStock - change.Transfer
		encoded, err := json.Marshal(sizes)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `UPDATE products SET stock = $1, sizes_stock = $2,
			try_at_home_stock_version = GREATEST(1, try_at_home_stock_version) WHERE id = $3`,
			stock-change.Transfer, string(encoded), change.ProductID); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE try_at_home_variants SET available = $4, enabled = $5
		WHERE product_id = $1 AND colour = $2 AND size = $3`,
		change.ProductID, change.Colour, change.Size, available+change.Transfer, change.Enabled); err != nil {
		return err
	}
	if err := tryAtHomeAudit(ctx, tx, "", 0, actor, "variant_updated", change); err != nil {
		return err
	}
	return tx.Commit()
}

func releaseTryAtHomeStock(ctx context.Context, tx *sql.Tx, itemID int64) error {
	result, err := tx.ExecContext(ctx, `UPDATE try_at_home_variants v SET available = v.available + 1
		FROM try_at_home_items i WHERE i.id = $1 AND v.product_id = i.product_id
			AND v.colour = i.colour AND v.size = i.size`, itemID)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrTryAtHomeUnavailable
	}
	return nil
}

func cancelTryAtHomeReservation(ctx context.Context, tx *sql.Tx, orderID string) error {
	rows, err := tx.QueryContext(ctx, `UPDATE try_at_home_items i SET status = 'CANCELLED'
		FROM try_at_home_checkouts t WHERE t.order_id = $1 AND t.id = i.checkout_id AND i.status = 'RESERVED'
		RETURNING i.id, i.checkout_id`, orderID)
	if err != nil {
		return err
	}
	type releasedItem struct {
		id         int64
		checkoutID string
	}
	var items []releasedItem
	for rows.Next() {
		var item releasedItem
		if err := rows.Scan(&item.id, &item.checkoutID); err != nil {
			rows.Close()
			return err
		}
		items = append(items, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, item := range items {
		if err := releaseTryAtHomeStock(ctx, tx, item.id); err != nil {
			return err
		}
		if err := tryAtHomeAudit(ctx, tx, item.checkoutID, item.id, "system", "reservation_cancelled", nil); err != nil {
			return err
		}
	}
	return nil
}

type TryAtHomeAction struct {
	Action            string `json:"action"`
	Condition         string `json:"condition"`
	UnitCostPaise     *int64 `json:"unitCostPaise"`
	DeliveryCostPaise *int64 `json:"deliveryCostPaise"`
	HandlingCostPaise *int64 `json:"handlingCostPaise"`
}

func (r *TryAtHomeRepository) Transition(ctx context.Context, itemID int64, actor string, action TryAtHomeAction) error {
	action.Condition = strings.TrimSpace(action.Condition)
	if len(action.Condition) > 1000 {
		return ErrTryAtHomeConflict
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var orderID sql.NullString
	var checkoutID, orderStatus, status, reqType string
	var paymentPending, refunded bool
	err = tx.QueryRowContext(ctx, `SELECT t.order_id, COALESCE(t.request_type, 'ORDER_ADDON'), COALESCE(o.status, '')
		FROM try_at_home_items i
		JOIN try_at_home_checkouts t ON t.id = i.checkout_id
		LEFT JOIN orders o ON o.id = t.order_id
		WHERE i.id = $1 FOR UPDATE OF t`,
		itemID).Scan(&orderID, &reqType, &orderStatus)
	if err != nil {
		return err
	}
	isStandalone := reqType == models.TryAtHomeRequestStandalone || !orderID.Valid
	if !isStandalone {
		err = tx.QueryRowContext(ctx, `SELECT status FROM orders WHERE id = $1 FOR UPDATE`, orderID.String).Scan(&orderStatus)
		if err != nil {
			return err
		}
	}
	err = tx.QueryRowContext(ctx, `SELECT checkout_id, i.status, t.refunded, (
		i.pending_order_id IS NOT NULL OR EXISTS (
			SELECT 1 FROM try_at_home_payments p WHERE p.item_id = i.id AND p.status IN ('pending', 'review')
		)
	) FROM try_at_home_items i JOIN try_at_home_checkouts t ON t.id = i.checkout_id
	WHERE i.id = $1 FOR UPDATE OF i`,
		itemID).Scan(&checkoutID, &status, &refunded, &paymentPending)
	if err != nil {
		return err
	}

	var next string
	var release bool
	switch action.Action {
	case "prepare":
		if status == "RESERVED" && (isStandalone || orderStatus == "paid") && !refunded {
			next = "PREPARED"
		}
	case "dispatch":
		if (status != "PREPARED" && status != "CANCELLED") || (!isStandalone && orderStatus != "paid") || refunded {
			return ErrTryAtHomeConflict
		}
		if isStandalone {
			return dispatchStandaloneTryAtHome(ctx, tx, checkoutID, actor)
		}
		return dispatchTryAtHomeOrder(ctx, tx, orderID.String, checkoutID, actor)
	case "handover":
		if status == "DISPATCHED" && !refunded {
			next = "DELIVERED_FOR_TRY_ON"
		}
		if !isStandalone && status == "CANCELLED" && orderStatus == "dispatched_instant" && !refunded {
			result, err := tx.ExecContext(ctx, `UPDATE orders SET status = 'delivered' WHERE id = $1 AND NOT EXISTS (
				SELECT 1 FROM try_at_home_items WHERE checkout_id = $2 AND status <> 'CANCELLED'
			)`, orderID.String, checkoutID)
			if err != nil {
				return err
			}
			if count, err := result.RowsAffected(); err != nil || count != 1 {
				return ErrTryAtHomeConflict
			}
			if err := tryAtHomeAudit(ctx, tx, checkoutID, 0, actor, "main_order_handed_over", action); err != nil {
				return err
			}
			return tx.Commit()
		}
	case "decline":
		if status == "DELIVERED_FOR_TRY_ON" && !paymentPending {
			next = "NOT_PURCHASED"
		}
	case "return", "damage", "missing":
		switch status {
		case "DISPATCHED", "DELIVERED_FOR_TRY_ON", "NOT_PURCHASED", "EXPIRED", "PURCHASE_PENDING":
			if !paymentPending {
				if action.Condition == "" {
					return fmt.Errorf("%w Please enter a condition note or reason before saving.", ErrTryAtHomeConflict)
				}
				next = map[string]string{"return": "RETURNED", "damage": "DAMAGED", "missing": "MISSING"}[action.Action]
				release = !isStandalone && next == "RETURNED"
			}
		}
	case "cancel":
		if (status == "RESERVED" || status == "PREPARED") && (isStandalone || orderStatus != "pending") {
			next = "CANCELLED"
			release = !isStandalone
		}
	case "cost":
		next = status
	}
	if next == "" {
		return fmt.Errorf("%w This item cannot perform the requested action.", ErrTryAtHomeConflict)
	}
	if release {
		if err := releaseTryAtHomeStock(ctx, tx, itemID); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_items SET status = $2,
		condition = COALESCE(NULLIF($3, ''), condition),
		handed_over_at = CASE WHEN $4 = 'handover' THEN NOW() ELSE handed_over_at END,
		unit_cost_paise = COALESCE($5, unit_cost_paise) WHERE id = $1`,
		itemID, next, action.Condition, action.Action, action.UnitCostPaise); err != nil {
		return err
	}
	if action.DeliveryCostPaise != nil || action.HandlingCostPaise != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_checkouts SET
			delivery_cost_paise = COALESCE($2, delivery_cost_paise), handling_cost_paise = COALESCE($3, handling_cost_paise)
			WHERE id = $1`, checkoutID, action.DeliveryCostPaise, action.HandlingCostPaise); err != nil {
			return err
		}
	}
	if !isStandalone && action.Action == "handover" {
		if _, err := tx.ExecContext(ctx, `UPDATE orders SET status = 'delivered'
			WHERE id = $1 AND status = 'dispatched_instant'
			AND NOT EXISTS (SELECT 1 FROM try_at_home_items WHERE checkout_id = $2 AND status IN ('RESERVED', 'PREPARED', 'DISPATCHED'))`,
			orderID.String, checkoutID); err != nil {
			return err
		}
	}
	if isStandalone {
		if err := syncStandaloneCheckoutStatus(ctx, tx, checkoutID, actor); err != nil {
			return err
		}
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, itemID, actor, action.Action, action); err != nil {
		return err
	}
	return tx.Commit()
}

func dispatchStandaloneTryAtHome(ctx context.Context, tx *sql.Tx, checkoutID, actor string) error {
	var allPacked bool
	if err := tx.QueryRowContext(ctx, `SELECT NOT EXISTS (SELECT 1 FROM try_at_home_items
		WHERE checkout_id = $1 AND status NOT IN ('PREPARED', 'CANCELLED'))`, checkoutID).Scan(&allPacked); err != nil {
		return err
	}
	if !allPacked {
		return fmt.Errorf("%w Verify and pack every Try at Home item before dispatch.", ErrTryAtHomeConflict)
	}
	if _, err := tx.ExecContext(ctx, `WITH dispatched AS (
		UPDATE try_at_home_items SET status = 'DISPATCHED' WHERE checkout_id = $1 AND status = 'PREPARED'
		RETURNING id, checkout_id
	)
	INSERT INTO try_at_home_audit (checkout_id, item_id, actor, action)
	SELECT checkout_id, id, $2, 'dispatch' FROM dispatched`, checkoutID, actor); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_checkouts SET status = 'DISPATCHED' WHERE id = $1`, checkoutID); err != nil {
		return err
	}
	return tx.Commit()
}

func syncStandaloneCheckoutStatus(ctx context.Context, tx *sql.Tx, checkoutID, actor string) error {
	var reserved, prepared, dispatched, delivered, pending, activeTotal int
	err := tx.QueryRowContext(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE status = 'RESERVED'),
			COUNT(*) FILTER (WHERE status = 'PREPARED'),
			COUNT(*) FILTER (WHERE status = 'DISPATCHED'),
			COUNT(*) FILTER (WHERE status = 'DELIVERED_FOR_TRY_ON'),
			COUNT(*) FILTER (WHERE status = 'PURCHASE_PENDING'),
			COUNT(*) FILTER (WHERE status NOT IN ('CANCELLED', 'RETURNED', 'CONVERTED_TO_PURCHASE', 'DAMAGED', 'MISSING'))
		FROM try_at_home_items WHERE checkout_id = $1
	`, checkoutID).Scan(&reserved, &prepared, &dispatched, &delivered, &pending, &activeTotal)
	if err != nil {
		return err
	}
	var allCancelled bool
	_ = tx.QueryRowContext(ctx, `SELECT NOT EXISTS (SELECT 1 FROM try_at_home_items WHERE checkout_id = $1 AND status <> 'CANCELLED')`, checkoutID).Scan(&allCancelled)

	newStatus := ""
	switch {
	case allCancelled:
		newStatus = "CANCELLED"
		if _, err := releaseStandaloneTicket(ctx, tx, checkoutID, actor); err != nil {
			return err
		}
	case activeTotal == 0:
		newStatus = "COMPLETED"
	case delivered > 0 || pending > 0:
		newStatus = "DELIVERED"
	case dispatched > 0:
		newStatus = "DISPATCHED"
	case reserved == 0 && prepared > 0:
		newStatus = "PREPARED"
	default:
		newStatus = "BOOKED"
	}
	_, err = tx.ExecContext(ctx, `UPDATE try_at_home_checkouts SET status = $2 WHERE id = $1`, checkoutID, newStatus)
	return err
}

func dispatchTryAtHomeOrder(ctx context.Context, tx *sql.Tx, orderID, checkoutID, actor string) error {
	var allPacked bool
	if err := tx.QueryRowContext(ctx, `SELECT NOT EXISTS (SELECT 1 FROM try_at_home_items
		WHERE checkout_id = $1 AND status NOT IN ('PREPARED', 'CANCELLED'))`, checkoutID).Scan(&allPacked); err != nil {
		return err
	}
	if !allPacked {
		return fmt.Errorf("%w Verify and pack every Try at Home item before dispatch.", ErrTryAtHomeConflict)
	}
	if _, err := tx.ExecContext(ctx, `WITH dispatched AS (
		UPDATE try_at_home_items SET status = 'DISPATCHED' WHERE checkout_id = $1 AND status = 'PREPARED'
		RETURNING id, checkout_id
	)
	INSERT INTO try_at_home_audit (checkout_id, item_id, actor, action)
	SELECT checkout_id, id, $2, 'dispatch' FROM dispatched`, checkoutID, actor); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE orders SET status = 'dispatched_instant', shipped_at = $2 WHERE id = $1`,
		orderID, time.Now().UTC().Format(time.RFC3339)); err != nil {
		return err
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, 0, actor, "main_order_dispatched", nil); err != nil {
		return err
	}
	return tx.Commit()
}

func (r *TryAtHomeRepository) ExpireItems(ctx context.Context) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, `WITH expired AS (
		UPDATE try_at_home_items SET status = 'EXPIRED'
		WHERE status = 'DELIVERED_FOR_TRY_ON' AND handed_over_at <= NOW() - INTERVAL '48 hours'
		RETURNING id, checkout_id
	)
	INSERT INTO try_at_home_audit (checkout_id, item_id, actor, action)
	SELECT checkout_id, id, 'system', 'expired_awaiting_return' FROM expired`)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (r *TryAtHomeRepository) RequestReturn(ctx context.Context, uid string, itemID int64) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `SELECT t.id FROM try_at_home_items i
		JOIN try_at_home_checkouts t ON t.id = i.checkout_id WHERE i.id = $1 FOR UPDATE OF t`, itemID); err != nil {
		return err
	}
	var checkoutID string
	err = tx.QueryRowContext(ctx, `UPDATE try_at_home_items i SET status = 'NOT_PURCHASED'
		FROM try_at_home_checkouts t WHERE t.id = i.checkout_id AND t.uid = $1 AND i.id = $2
		AND i.status IN ('DELIVERED_FOR_TRY_ON', 'EXPIRED') RETURNING i.checkout_id`, uid, itemID).Scan(&checkoutID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrTryAtHomeUnavailable
	}
	if err != nil {
		return err
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, itemID, uid, "return_requested", nil); err != nil {
		return err
	}
	return tx.Commit()
}

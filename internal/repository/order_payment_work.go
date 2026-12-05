package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"ethnictouch/internal/models"
)

var ErrCheckoutAttemptConflict = errors.New("checkout attempt has changed")
var ErrCheckoutAttemptInProgress = errors.New("checkout attempt is already being processed")
var ErrPaymentReviewConflict = errors.New("order is no longer awaiting payment review")

func (r *postgresOrderRepo) FindCheckoutAttempt(id, userID, fingerprint string) (*models.Order, error) {
	var storedUser, storedFingerprint string
	err := r.db.QueryRow(`SELECT checkout_user_id, checkout_fingerprint FROM orders WHERE id = $1`, id).
		Scan(&storedUser, &storedFingerprint)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if storedUser != userID || storedFingerprint != fingerprint {
		return nil, ErrCheckoutAttemptConflict
	}
	return r.GetOrder(id)
}

func (r *postgresOrderRepo) ClaimCheckoutAttempt(orderID, leaseID string) (func(), error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result, err := r.db.ExecContext(ctx, `INSERT INTO checkout_attempt_leases (order_id, lease_id, expires_at)
		VALUES ($1, $2, now() + interval '2 minutes') ON CONFLICT (order_id) DO UPDATE
		SET lease_id = EXCLUDED.lease_id, expires_at = EXCLUDED.expires_at
		WHERE checkout_attempt_leases.expires_at <= now()`, orderID, leaseID)
	if err != nil {
		return nil, err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return nil, err
	}
	if count == 0 {
		return nil, ErrCheckoutAttemptInProgress
	}
	return func() {
		releaseCtx, release := context.WithTimeout(context.Background(), 3*time.Second)
		defer release()
		_, _ = r.db.ExecContext(releaseCtx, `DELETE FROM checkout_attempt_leases WHERE order_id = $1 AND lease_id = $2`, orderID, leaseID)
	}, nil
}

func enqueueOrderJobs(tx *sql.Tx, orderID string, kinds ...string) error {
	for _, kind := range kinds {
		if _, err := tx.Exec(`INSERT INTO order_confirmation_jobs(order_id, kind)
			VALUES ($1, $2) ON CONFLICT DO NOTHING`, orderID, kind); err != nil {
			return fmt.Errorf("enqueue order confirmation: %w", err)
		}
	}
	return nil
}

func queuePaidOrder(tx *sql.Tx, orderID string) error {
	if err := awardOrderSpinTicket(tx, orderID); err != nil {
		return err
	}
	if err := EnsureOrderReviewSpinTx(tx, orderID); err != nil {
		return err
	}
	// The order is locked by the caller. Advance the threshold exactly once per paid transition.
	if _, err := tx.Exec(`UPDATE system_config SET value = jsonb_set(
		value::jsonb, '{orders_since_last_kurthi}',
		to_jsonb(COALESCE((value::jsonb ->> 'orders_since_last_kurthi')::integer, 0) + 1)
	)::text WHERE key = 'spin_wheel_stats'`); err != nil {
		return err
	}
	return enqueueOrderJobs(tx, orderID, "spin", "gift", "email", "push")
}

func (r *postgresOrderRepo) RetryOrderSpinCredit(ctx context.Context, orderID string) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var userID string
	var awarded int
	if err := tx.QueryRowContext(ctx, `SELECT checkout_user_id, COALESCE(spin_tickets_awarded, 0)
		FROM orders WHERE id = $1 FOR UPDATE`, orderID).Scan(&userID, &awarded); err != nil {
		return err
	}
	if awarded == 0 && userID == "" {
		return errors.New("spin credit pending verified order ownership")
	}
	if awarded > 0 {
		return nil
	}
	if err := awardOrderSpinTicket(tx, orderID); err != nil {
		return err
	}
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(spin_tickets_awarded, 0) FROM orders WHERE id = $1`, orderID).Scan(&awarded); err != nil {
		return err
	}
	if awarded == 0 {
		return errors.New("customer profile is not ready for spin credit")
	}
	return tx.Commit()
}

type OrderConfirmationJob struct {
	OrderID    string
	Kind       string
	Attempts   int
	EmailOrder *models.Order
}

func (r *postgresOrderRepo) ClaimConfirmationJob(ctx context.Context) (*OrderConfirmationJob, error) {
	var job OrderConfirmationJob
	var emailOrder string
	err := r.db.QueryRowContext(ctx, `WITH next AS (
		SELECT j.order_id, j.kind FROM order_confirmation_jobs j
		WHERE j.completed_at IS NULL AND j.available_at <= now()
        AND j.kind NOT IN ('address_reminder_1', 'address_reminder_2')
		AND (j.kind <> 'spin' OR EXISTS (
            SELECT 1 FROM orders o WHERE o.id = j.order_id AND (o.checkout_user_id <> '' OR o.spin_tickets_awarded > 0)
        ))
        AND (j.kind <> 'email' OR NOT EXISTS (
			SELECT 1 FROM order_confirmation_jobs gift
			WHERE gift.order_id = j.order_id AND gift.kind = 'gift' AND gift.completed_at IS NULL AND gift.attempts < 3
		))
		ORDER BY j.available_at, j.order_id, j.kind LIMIT 1 FOR UPDATE OF j SKIP LOCKED
	)
	UPDATE order_confirmation_jobs j SET available_at = now() + interval '2 minutes', attempts = j.attempts + 1
	FROM next WHERE j.order_id = next.order_id AND j.kind = next.kind
	RETURNING j.order_id, j.kind, j.attempts, COALESCE(j.email_order::text, '')`).Scan(&job.OrderID, &job.Kind, &job.Attempts, &emailOrder)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err == nil && emailOrder != "" {
		err = json.Unmarshal([]byte(emailOrder), &job.EmailOrder)
	}
	return &job, err
}

func (r *postgresOrderRepo) SaveConfirmationEmail(ctx context.Context, job OrderConfirmationJob, order *models.Order) error {
	snapshot, err := json.Marshal(order)
	if err != nil {
		return err
	}
	result, err := r.db.ExecContext(ctx, `UPDATE order_confirmation_jobs SET email_order = $4::jsonb
		WHERE order_id = $1 AND kind = $2 AND attempts = $3 AND completed_at IS NULL AND email_order IS NULL`,
		job.OrderID, job.Kind, job.Attempts, string(snapshot))
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count != 1 {
		return errors.New("confirmation email job lease has changed")
	}
	return err
}

func (r *postgresOrderRepo) FinishConfirmationJob(ctx context.Context, job OrderConfirmationJob, deliveryErr error) error {
	delay := min(job.Attempts, 12) * int((5 * time.Minute).Seconds())
	_, err := r.db.ExecContext(ctx, `WITH finished AS (UPDATE order_confirmation_jobs
		SET completed_at = CASE WHEN $4 THEN now() ELSE NULL END, available_at = now() + $5::integer * interval '1 second',
			email_order = CASE WHEN $4 THEN NULL ELSE email_order END
		WHERE order_id = $1 AND kind = $2 AND attempts = $3 AND completed_at IS NULL
        RETURNING order_id
    ) UPDATE orders SET pickup_notification_sent=TRUE
      WHERE id IN (SELECT order_id FROM finished)
      AND $2='preorder_ready_email' AND $4 AND status='READY_FOR_PICKUP'`,
		job.OrderID, job.Kind, job.Attempts, deliveryErr == nil, delay)
	return err
}

func (r *postgresOrderRepo) ResolvePaymentReview(ctx context.Context, orderID, paymentID, adminEmail, action, refundID string) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	order, err := scanOrder(tx.QueryRowContext(ctx, `SELECT `+orderColumns+` FROM orders WHERE id = $1 FOR UPDATE`, orderID))
	if err != nil {
		return err
	}
	if order.Status != "payment_review" || order.RazorpayPaymentID != paymentID || paymentID == "" {
		return ErrPaymentReviewConflict
	}
	status := "refunded"
	switch action {
	case "fulfill":
		order.Items, err = readOrderItems(tx, order)
		if err != nil {
			return err
		}
		if len(order.Items) == 0 {
			return errors.New("order has no items to fulfill")
		}
		for _, item := range order.Items {
			if item.ProductID == "" {
				return errors.New("a product in the order has been removed")
			}
		}
		if err := reserveOrder(tx, &order, order.CouponCode); err != nil {
			return err
		}
		status = "paid"
	case "refund":
	default:
		return errors.New("invalid payment resolution")
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO order_payment_resolution (order_id, action, admin_email, payment_id, refund_id)
		VALUES ($1, $2, $3, $4, $5)`, orderID, action, adminEmail, paymentID, refundID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE orders SET status = $1 WHERE id = $2`, status, orderID); err != nil {
		return err
	}
	if status == "paid" {
		if err := queuePaidOrder(tx, orderID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"ethnictouch/internal/models"
)

var (
	ErrReviewSpinAlreadyClaimed = errors.New("you already claimed the free spin for this order")
	ErrReviewOrderProduct       = errors.New("selected product is not part of this order")
	ErrReviewOrderUnconfirmed   = errors.New("order must be confirmed before leaving a rating")
)

type PendingReviewItem struct {
	ProductID   string `json:"productId"`
	ProductName string `json:"productName"`
	ImageURL    string `json:"imageUrl"`
	Size        string `json:"size,omitempty"`
	Quantity    int    `json:"quantity"`
}

type PendingReviewOrder struct {
	OrderID   string              `json:"orderId"`
	CreatedAt string              `json:"createdAt"`
	Status    string              `json:"status"`
	Items     []PendingReviewItem `json:"items"`
}

type ReviewSpinStore struct {
	DB *sql.DB
}

// EnsureOrderReviewSpinTx records a pending post-order rating-for-spin reward entry once per confirmed order.
func EnsureOrderReviewSpinTx(tx *sql.Tx, orderID string) error {
	_, err := tx.Exec(`
		INSERT INTO order_review_spins (order_id, user_id, customer_email)
		SELECT id, COALESCE(checkout_user_id, ''), COALESCE(customer_email, '')
		FROM orders
		WHERE id = $1 AND COALESCE(checkout_user_id, '') <> ''
		ON CONFLICT (order_id) DO NOTHING`, orderID)
	if err != nil {
		return fmt.Errorf("ensure order review spin: %w", err)
	}
	return nil
}

func (s ReviewSpinStore) EnsureAndGetOrderReviewStatus(ctx context.Context, order *models.Order) string {
	if s.DB == nil || order == nil || order.ID == "" || order.CheckoutUserID == "" {
		return ""
	}
	switch order.Status {
	case "pending", "cancelled", "payment_failed", "payment_review":
		return ""
	}
	_, _ = s.DB.ExecContext(ctx, `
		INSERT INTO order_review_spins (order_id, user_id, customer_email)
		VALUES ($1, $2, $3)
		ON CONFLICT (order_id) DO NOTHING`,
		order.ID, order.CheckoutUserID, order.CustomerEmail)

	var status string
	if err := s.DB.QueryRowContext(ctx, `SELECT status FROM order_review_spins WHERE order_id = $1`, order.ID).Scan(&status); err != nil {
		return ""
	}
	return status
}

func (s ReviewSpinStore) ListPendingBacklog(ctx context.Context, userID string) ([]PendingReviewOrder, error) {
	if s.DB == nil || userID == "" {
		return []PendingReviewOrder{}, nil
	}
	rows, err := s.DB.QueryContext(ctx, `
		SELECT ors.order_id, COALESCE(o.created_at, ''), o.status
		FROM order_review_spins ors
		JOIN orders o ON o.id = ors.order_id
		WHERE ors.user_id = $1
		  AND ors.status = 'pending'
		  AND o.status NOT IN ('pending', 'cancelled', 'payment_failed')
		ORDER BY ors.created_at DESC
		LIMIT 25`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []PendingReviewOrder
	for rows.Next() {
		var entry PendingReviewOrder
		if err := rows.Scan(&entry.OrderID, &entry.CreatedAt, &entry.Status); err != nil {
			return nil, err
		}
		result = append(result, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(result) == 0 {
		return []PendingReviewOrder{}, nil
	}

	for i := range result {
		itemRows, err := s.DB.QueryContext(ctx, `
			SELECT COALESCE(oi.product_id, ''), COALESCE(p.name, ''), COALESCE(p.image_url, ''), COALESCE(oi.size, ''), oi.quantity
			FROM order_items oi
			LEFT JOIN products p ON p.id = oi.product_id
			WHERE oi.order_id = $1`, result[i].OrderID)
		if err != nil {
			return nil, err
		}
		var items []PendingReviewItem
		for itemRows.Next() {
			var it PendingReviewItem
			if err := itemRows.Scan(&it.ProductID, &it.ProductName, &it.ImageURL, &it.Size, &it.Quantity); err != nil {
				itemRows.Close()
				return nil, err
			}
			items = append(items, it)
		}
		itemErr := itemRows.Err()
		itemRows.Close()
		if itemErr != nil {
			return nil, itemErr
		}
		result[i].Items = items
	}
	return result, nil
}

func creditReviewSpinTx(ctx context.Context, tx *sql.Tx, userID, email, displayName string) (int, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	name := displayName
	if name == "" {
		name = "Valued Patron"
	}
	var availableSpins int
	err := tx.QueryRowContext(ctx, `
		INSERT INTO profiles (user_id, email, full_name, phone, address, city, state, zip_code, created_at, updated_at, available_spins)
		VALUES ($1, $2, $3, '', '', '', '', '', $4, $4, 1)
		ON CONFLICT (user_id) DO UPDATE
		SET available_spins = COALESCE(profiles.available_spins, 0) + 1,
		    updated_at = EXCLUDED.updated_at
		RETURNING available_spins`,
		userID, email, name, now).Scan(&availableSpins)
	return availableSpins, err
}

func (s ReviewSpinStore) CompleteOrderReviewAndAwardSpin(
	ctx context.Context,
	userID, email, displayName, orderID, productID string,
	rating int, comment, fit string,
) (models.ProductReview, int, error) {
	var review models.ProductReview
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return review, 0, err
	}
	defer tx.Rollback()

	var ownerUID, orderStatus string
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(checkout_user_id, ''), status FROM orders WHERE id = $1 FOR UPDATE`, orderID).
		Scan(&ownerUID, &orderStatus)
	if err != nil {
		return review, 0, err
	}
	if ownerUID != userID {
		return review, 0, sql.ErrNoRows
	}
	switch orderStatus {
	case "pending", "cancelled", "payment_failed":
		return review, 0, ErrReviewOrderUnconfirmed
	}

	var matchedProduct int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM order_items WHERE order_id = $1 AND product_id = $2 LIMIT 1`, orderID, productID).
		Scan(&matchedProduct); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return review, 0, ErrReviewOrderProduct
		}
		return review, 0, err
	}

	if err := EnsureOrderReviewSpinTx(tx, orderID); err != nil {
		return review, 0, err
	}

	var backlogStatus string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM order_review_spins WHERE order_id = $1 FOR UPDATE`, orderID).
		Scan(&backlogStatus); err != nil {
		return review, 0, err
	}
	if backlogStatus == "completed" {
		return review, 0, ErrReviewSpinAlreadyClaimed
	}

	userName := displayName
	if userName == "" {
		userName = "Verified shopper"
	}
	createdAt := time.Now().UTC().Format(time.RFC3339)
	var verified bool
	err = tx.QueryRowContext(ctx, `
		INSERT INTO product_reviews (product_id, user_name, user_email, rating, comment, created_at, fit, reviewer_uid)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		RETURNING id, (reviewer_uid <> '' AND EXISTS (
			SELECT 1 FROM orders o JOIN order_items i ON i.order_id = o.id
			WHERE o.checkout_user_id = product_reviews.reviewer_uid
			  AND i.product_id = product_reviews.product_id
			  AND o.status IN ('delivered', 'picked_up', 'COLLECTED')
		))`,
		productID, userName, email, rating, comment, createdAt, fit, userID).Scan(&review.ID, &verified)
	if err != nil {
		return review, 0, err
	}

	availableSpins, err := creditReviewSpinTx(ctx, tx, userID, email, displayName)
	if err != nil {
		return review, 0, err
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE order_review_spins
		SET status = 'completed', review_id = $2, rated_product_id = $3, completed_at = NOW()
		WHERE order_id = $1`, orderID, review.ID, productID); err != nil {
		return review, 0, err
	}

	if err := tx.Commit(); err != nil {
		return review, 0, err
	}

	review.ProductID = productID
	review.UserName = userName
	review.UserEmail = email
	review.Rating = rating
	review.Comment = comment
	review.CreatedAt = createdAt
	review.Fit = fit
	review.VerifiedPurchase = verified
	return review, availableSpins, nil
}

// TryClaimPendingSpinForProduct awards the pending order review spin if the user reviews a product from an unrated order.
func (s ReviewSpinStore) TryClaimPendingSpinForProduct(ctx context.Context, userID, email, displayName, productID string, reviewID int) (bool, int, error) {
	if s.DB == nil || userID == "" || productID == "" {
		return false, 0, nil
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return false, 0, err
	}
	defer tx.Rollback()

	var orderID string
	err = tx.QueryRowContext(ctx, `
		SELECT ors.order_id
		FROM order_review_spins ors
		JOIN orders o ON o.id = ors.order_id
		JOIN order_items oi ON oi.order_id = ors.order_id
		WHERE ors.user_id = $1
		  AND ors.status = 'pending'
		  AND o.status NOT IN ('pending', 'cancelled', 'payment_failed')
		  AND oi.product_id = $2
		ORDER BY ors.created_at ASC
		LIMIT 1
		FOR UPDATE OF ors SKIP LOCKED`, userID, productID).Scan(&orderID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, 0, nil
	}
	if err != nil {
		return false, 0, err
	}

	availableSpins, err := creditReviewSpinTx(ctx, tx, userID, email, displayName)
	if err != nil {
		return false, 0, err
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE order_review_spins
		SET status = 'completed', review_id = $2, rated_product_id = $3, completed_at = NOW()
		WHERE order_id = $1`, orderID, reviewID, productID); err != nil {
		return false, 0, err
	}
	if err := tx.Commit(); err != nil {
		return false, 0, err
	}
	return true, availableSpins, nil
}

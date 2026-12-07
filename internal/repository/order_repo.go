package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"ethnictouch/internal/models"
)

// Sentinel errors for preorder pickup operations.
var ErrAlreadyCollected = fmt.Errorf("order already marked as collected")
var ErrInvalidPreorderStatus = fmt.Errorf("invalid status transition for preorder order")
var ErrInvalidShipmentTransition = fmt.Errorf("order is not eligible for this shipment update")

func RecentConfirmedOrderIDs(ctx context.Context, db *sql.DB) ([]string, error) {
	rows, err := db.QueryContext(ctx, `SELECT id FROM orders
		WHERE (NULLIF(razorpay_payment_id, '') IS NOT NULL AND status NOT IN ('pending', 'pending_payment', 'cancelled', 'payment_review', 'refunded'))
		   OR status IN ('paid', 'picked_up', 'COLLECTED')
		ORDER BY created_at DESC, id DESC LIMIT 50`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

type OrderRepository interface {
	GetOrder(orderID string) (*models.Order, error)
	GetOrderDetails(order *models.Order) error
	GetOrderByRazorpayID(razorpayOrderID string) (*models.Order, error)
	GetAllOrders(scope models.OrderListScope) ([]models.Order, error)
	GetOrdersPaginated(scope models.OrderListScope, limit, offset int, search, status, orderType string) ([]models.Order, int, error)
	GetAdminOrders(orderID string) ([]models.Order, error)
	GetPendingDeliveryOrders() ([]models.Order, error)
	ClaimPendingDeliveryOrders(limit int, orderID string) ([]models.Order, error)
	FinishDeliveryDispatch(orderID string, startedAt *time.Time, status, tracking, reason string) error
	ResolveDeliveryDispatch(orderID, tracking string) error
	ApplyCarrierTrackingUpdate(orderID, status, tracking, eventTime string) error
	RecordShipmentEvent(orderID, tracking string, event models.ShipmentEvent) error
	ClaimTrackingOrders() ([]models.Order, error)
	CreateOrderWithTransaction(order *models.Order, stockDeductions map[string]int, couponCode string) error
	UpdateOrderStatus(orderID, status, paymentID, tracking, shippedAt, unlockedGift string) error
	RecordCapturedPayment(orderID, paymentID string) (status string, changed bool, err error)
	SaveOrderGift(orderID, gift string, coupon *models.Coupon) (string, error)
	ConfirmStorePickup(orderID string) error
	CancelPendingOrder(orderID string) error
	// Preorder pickup methods
	ConfirmPreorderPickup(orderID, adminEmail, notes string) error
	MarkPreorderPickupReady(orderID string) error
	MarkAllPreorderPickupReady() (int, error)
	GetPreorderPickupOrders(filter string) ([]models.Order, error)
	GetPreorderPickupAudit(orderID string) ([]models.PreorderPickupAuditEntry, error)
	MarkPickupNotificationSent(orderID string) error
}

type postgresOrderRepo struct {
	policyEffectiveAt time.Time
	db                *sql.DB
}

func NewOrderRepository(db *sql.DB) *postgresOrderRepo {
	date, _ := time.Parse(time.RFC3339, strings.TrimSpace(os.Getenv("AFTER_SALES_POLICY_EFFECTIVE_AT")))
	return &postgresOrderRepo{db: db, policyEffectiveAt: date}
}

// orderColumns is the shared SELECT column list for orders.
const orderColumns = `id, checkout_user_id, customer_email, total_amount, discount_amt, coupon_code, status, created_at,
	COALESCE(razorpay_order_id, ''), COALESCE(razorpay_payment_id, ''),
	COALESCE(tracking_number, ''), COALESCE(shipped_at, ''), COALESCE(unlocked_gift, ''),
	COALESCE(shipping_name, ''), COALESCE(shipping_phone, ''), COALESCE(shipping_address, ''),
	COALESCE(shipping_city, ''), COALESCE(shipping_state, ''), COALESCE(shipping_zip_code, ''),
	COALESCE(checkout_type, 'delivery'), COALESCE(payment_method, 'online'),
	COALESCE(fulfilment_type, ''), COALESCE(pickup_location_snapshot, ''),
	COALESCE(pickup_collected_at, ''), COALESCE(pickup_collected_by, ''),
	COALESCE(pickup_notification_sent, FALSE), dispatch_started_at, COALESCE(dispatch_error, ''), spin_tickets_awarded,
	COALESCE((SELECT e.status FROM order_tracking_events e WHERE e.order_id = orders.id
		ORDER BY e.occurred_at DESC, e.status DESC LIMIT 1), ''),
	delivered_at, COALESCE(delivery_time_source, ''), delivery_time_conflict, after_sales_policy`

func scanOrder(scanner interface {
	Scan(dest ...interface{}) error
}) (models.Order, error) {
	var o models.Order
	err := scanner.Scan(
		&o.ID, &o.CheckoutUserID, &o.CustomerEmail, &o.TotalAmount, &o.DiscountAmt, &o.CouponCode, &o.Status, &o.CreatedAt,
		&o.RazorpayOrderID, &o.RazorpayPaymentID, &o.TrackingNumber, &o.ShippedAt, &o.UnlockedGift,
		&o.ShippingName, &o.ShippingPhone, &o.ShippingAddress, &o.ShippingCity, &o.ShippingState, &o.ShippingZIPCode,
		&o.CheckoutType, &o.PaymentMethod,
		&o.FulfilmentType, &o.PickupLocationSnapshot,
		&o.PickupCollectedAt, &o.PickupCollectedBy, &o.PickupNotificationSent,
		&o.DispatchStartedAt, &o.DispatchError, &o.SpinTicketsAwarded, &o.TrackingStatus,
		&o.DeliveredAt, &o.DeliveryTimeSource, &o.DeliveryTimeConflict, &o.AfterSalesPolicy,
	)
	if err == nil {
		o.IsPreorder = o.FulfilmentType == models.FulfilmentTypePreorderStorePickup || o.FulfilmentType == models.FulfilmentTypePreorderHomeDelivery
	}
	return o, err
}

func (r *postgresOrderRepo) GetOrder(orderID string) (*models.Order, error) {
	row := r.db.QueryRow(`SELECT `+orderColumns+` FROM orders WHERE id = $1`, orderID)
	o, err := scanOrder(row)
	if err != nil {
		return nil, err
	}
	items, err := r.getOrderItems(o)
	if err == nil {
		o.Items = items
	}
	return &o, nil
}

func (r *postgresOrderRepo) GetOrderDetails(order *models.Order) error {
	rows, err := r.db.Query(`SELECT status, occurred_at, location FROM order_tracking_events
		WHERE order_id = $1 ORDER BY occurred_at DESC, status DESC LIMIT 50`, order.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var event models.ShipmentEvent
		if err := rows.Scan(&event.Status, &event.OccurredAt, &event.Location); err != nil {
			return err
		}
		order.TrackingEvents = append(order.TrackingEvents, event)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := r.db.QueryRow(`SELECT code FROM coupons WHERE id = $1`, models.OrderGiftCouponIDPrefix+order.ID).
		Scan(&order.EarnedCoupon); err != nil && err != sql.ErrNoRows {
		return err
	}
	return nil
}

func (r *postgresOrderRepo) getOrderItems(order models.Order) ([]models.OrderItem, error) {
	return readOrderItems(r.db, order)
}

func readOrderItems(db interface {
	Query(query string, args ...any) (*sql.Rows, error)
}, order models.Order) ([]models.OrderItem, error) {
	rows, err := db.Query(`
		SELECT COALESCE(oi.product_id, ''), oi.quantity, oi.price_at_qty, COALESCE(p.name, ''), COALESCE(oi.size, ''), COALESCE(p.image_url, '')
		FROM order_items oi
		LEFT JOIN products p ON oi.product_id = p.id
		WHERE oi.order_id = $1`, order.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var items []models.OrderItem
	for rows.Next() {
		// Checkout records a single fulfillment type for all items in the order.
		it := models.OrderItem{IsPreorder: order.IsPreorder}
		if err := rows.Scan(&it.ProductID, &it.Quantity, &it.PriceAtQty, &it.ProductName, &it.Size, &it.ImageURL); err != nil {
			return nil, err
		}
		items = append(items, it)
	}
	return items, rows.Err()
}

func (r *postgresOrderRepo) ConfirmStorePickup(orderID string) error {
	tx, err := r.db.Begin()
	if err != nil {
		return fmt.Errorf("failed to start order transaction: %w", err)
	}
	defer tx.Rollback()
	var status, checkoutType, paymentMethod, fulfilmentType string
	if err := tx.QueryRow(`SELECT status, COALESCE(checkout_type, ''), COALESCE(payment_method, 'online'), COALESCE(fulfilment_type, '')
		FROM orders WHERE id = $1 FOR UPDATE`, orderID).Scan(&status, &checkoutType, &paymentMethod, &fulfilmentType); err != nil {
		return err
	}
	if checkoutType != "pickup" || fulfilmentType != "" {
		return fmt.Errorf("order is not eligible for regular store pickup")
	}
	if paymentMethod == "online" && (status == "paid" || status == "ready_for_pickup") {
		if _, err := tx.Exec(`UPDATE orders SET status = 'picked_up', pickup_collected_at = $2 WHERE id = $1`, orderID, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			return fmt.Errorf("confirm prepaid store pickup: %w", err)
		}
		return tx.Commit()
	}
	if paymentMethod != "offline_qr" || status != "pending_payment" {
		return fmt.Errorf("order is not awaiting in-store payment")
	}

	// 1. Fetch order items
	rows, err := tx.Query(`SELECT product_id, quantity, COALESCE(size, '') FROM order_items WHERE order_id = $1`, orderID)
	if err != nil {
		return fmt.Errorf("failed to fetch order items: %w", err)
	}
	defer rows.Close()

	var items []models.OrderItem
	for rows.Next() {
		var item models.OrderItem
		if err := rows.Scan(&item.ProductID, &item.Quantity, &item.Size); err != nil {
			return err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if len(items) == 0 {
		return fmt.Errorf("pickup order has no items")
	}
	if err := deductOrderStock(tx, items); err != nil {
		return err
	}

	// 3. Update order status
	_, err = tx.Exec(`UPDATE orders SET status = 'picked_up', pickup_collected_at = $2 WHERE id = $1`, orderID, time.Now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		return fmt.Errorf("failed to update order status: %w", err)
	}
	if err := awardOrderSpinTicket(tx, orderID); err != nil {
		return err
	}
	if err := EnsureOrderReviewSpinTx(tx, orderID); err != nil {
		return err
	}
	if err := enqueueOrderJobs(tx, orderID, "spin"); err != nil {
		return err
	}

	return tx.Commit()
}

func (r *postgresOrderRepo) GetAllOrders(scope models.OrderListScope) ([]models.Order, error) {
	var dbRows *sql.Rows
	var err error

	if scope.UserID != "" {
		dbRows, err = r.db.Query(`SELECT `+orderColumns+` FROM orders WHERE checkout_user_id = $1 AND status NOT IN ('cancelled', 'payment_failed') ORDER BY created_at DESC`, scope.UserID)
	} else if scope.Email != "" {
		dbRows, err = r.db.Query(`SELECT `+orderColumns+`
			FROM orders WHERE LOWER(customer_email) = LOWER($1)
			AND status NOT IN ('cancelled', 'payment_failed')
			ORDER BY created_at DESC`, scope.Email)
	} else {
		dbRows, err = r.db.Query(`SELECT ` + orderColumns + ` FROM orders ORDER BY created_at DESC`)
	}

	if err != nil {
		return nil, err
	}

	var orders []models.Order
	for dbRows.Next() {
		o, err := scanOrder(dbRows)
		if err == nil {
			orders = append(orders, o)
		}
	}
	dbRows.Close()

	for i := range orders {
		items, _ := r.getOrderItems(orders[i])
		orders[i].Items = items
	}

	return orders, nil
}

func (r *postgresOrderRepo) GetOrdersPaginated(scope models.OrderListScope, limit, offset int, search, status, orderType string) ([]models.Order, int, error) {
	if limit <= 0 {
		limit = 25
	}
	if offset < 0 {
		offset = 0
	}

	var conditions []string
	var args []any
	argIdx := 1

	if scope.UserID != "" {
		conditions = append(conditions, "checkout_user_id = $1")
		args = append(args, scope.UserID)
		argIdx++
	} else if scope.Email != "" {
		conditions = append(conditions, fmt.Sprintf("LOWER(customer_email) = LOWER($%d)", argIdx))
		args = append(args, scope.Email)
		argIdx++
	}

	if strings.TrimSpace(search) != "" {
		searchPattern := "%" + strings.ToLower(strings.TrimSpace(search)) + "%"
		conditions = append(conditions, fmt.Sprintf("(LOWER(id) LIKE $%d OR LOWER(customer_email) LIKE $%d OR LOWER(shipping_name) LIKE $%d OR LOWER(shipping_phone) LIKE $%d OR LOWER(tracking_number) LIKE $%d)", argIdx, argIdx, argIdx, argIdx, argIdx))
		args = append(args, searchPattern)
		argIdx++
	}

	if status != "" {
		switch status {
		case "actual":
			conditions = append(conditions, "status IN ('paid', 'shipped', 'delivered', 'ready_for_pickup', 'picked_up', 'dispatching', 'dispatch_review', 'dispatched_instant', 'AWAITING_PICKUP', 'READY_FOR_PICKUP', 'COLLECTED', 'preorder_production', 'preorder_quality_check', 'PICKUP_EXPIRED')")
		case "spin_review":
			conditions = append(conditions, "checkout_user_id = '' AND spin_tickets_awarded = 0 AND EXISTS (SELECT 1 FROM order_confirmation_jobs j WHERE j.order_id = orders.id AND j.kind = 'spin')")
		case "payment_review":
			conditions = append(conditions, "status = 'payment_review'")
		case "dispatch_review":
			conditions = append(conditions, "(status IN ('dispatch_review', 'dispatching') OR (dispatch_error IS NOT NULL AND dispatch_error != ''))")
		case "all":
			// no status filter
		default:
			conditions = append(conditions, fmt.Sprintf("status = $%d", argIdx))
			args = append(args, status)
			argIdx++
		}
	}

	if orderType != "" && orderType != "all" {
		switch orderType {
		case "pickup":
			conditions = append(conditions, "checkout_type = 'pickup'")
		case "delivery":
			conditions = append(conditions, "checkout_type IN ('delivery', 'hyderabad_instant')")
		}
	}

	whereClause := ""
	if len(conditions) > 0 {
		whereClause = "WHERE " + strings.Join(conditions, " AND ")
	}

	countQuery := "SELECT COUNT(*) FROM orders " + whereClause
	var total int
	if err := r.db.QueryRow(countQuery, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	selectQuery := fmt.Sprintf("SELECT %s FROM orders %s ORDER BY created_at DESC LIMIT $%d OFFSET $%d", orderColumns, whereClause, argIdx, argIdx+1)
	args = append(args, limit, offset)

	rows, err := r.db.Query(selectQuery, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	var orders []models.Order
	for rows.Next() {
		o, err := scanOrder(rows)
		if err == nil {
			orders = append(orders, o)
		}
	}

	for i := range orders {
		items, _ := r.getOrderItems(orders[i])
		orders[i].Items = items
	}

	if orders == nil {
		orders = []models.Order{}
	}

	return orders, total, nil
}

func (r *postgresOrderRepo) GetAdminOrders(orderID string) ([]models.Order, error) {
	if orderID != "" {
		o, err := r.GetOrder(orderID)
		if err != nil {
			return nil, err
		}
		return []models.Order{*o}, nil
	}
	return r.GetAllOrders(models.OrderListScope{})
}

func (r *postgresOrderRepo) CreateOrderWithTransaction(order *models.Order, stockDeductions map[string]int, couponCode string) error {
	tx, err := r.db.Begin()
	if err != nil {
		return fmt.Errorf("failed to start order transaction: %w", err)
	}
	defer tx.Rollback()

	if err := reserveOrder(tx, order, couponCode); err != nil {
		return err
	}

	// 3. Insert order record
	createdAt := time.Now().Format(time.RFC3339)
	if order.CreatedAt != "" {
		createdAt = order.CreatedAt
	}

	policy := "legacy"
	if placed, err := time.Parse(time.RFC3339Nano, createdAt); err == nil && !r.policyEffectiveAt.IsZero() && !placed.Before(r.policyEffectiveAt) {
		policy = models.AfterSalesPolicyVersion
	}
	_, err = tx.Exec(`INSERT INTO orders (id, customer_email, total_amount, discount_amt, coupon_code, status, created_at,
		razorpay_order_id, razorpay_payment_id,
		shipping_name, shipping_phone, shipping_address, shipping_city, shipping_state, shipping_zip_code,
		checkout_type, payment_method, fulfilment_type, pickup_location_snapshot, checkout_user_id, checkout_fingerprint, after_sales_policy)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
		order.ID, order.CustomerEmail, order.TotalAmount, order.DiscountAmt, order.CouponCode, order.Status, createdAt,
		order.RazorpayOrderID, order.RazorpayPaymentID, order.ShippingName, order.ShippingPhone, order.ShippingAddress,
		order.ShippingCity, order.ShippingState, order.ShippingZIPCode, order.CheckoutType, order.PaymentMethod,
		order.FulfilmentType, order.PickupLocationSnapshot, order.CheckoutUserID, order.CheckoutFingerprint, policy)
	if err != nil {
		return fmt.Errorf("failed to insert order: %w", err)
	}

	// 4. Insert order items
	for _, item := range order.Items {
		_, err = tx.Exec("INSERT INTO order_items (order_id, product_id, quantity, price_at_qty, size) VALUES ($1, $2, $3, $4, $5)",
			order.ID, item.ProductID, item.Quantity, item.PriceAtQty, item.Size)
		if err != nil {
			return fmt.Errorf("failed to insert order item: %w", err)
		}
	}

	if order.PaymentMethod == "offline_qr" {
		if err := EnsureOrderReviewSpinTx(tx, order.ID); err != nil {
			return err
		}
		if err := enqueueOrderJobs(tx, order.ID, "pickup_email"); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func deductOrderStock(tx *sql.Tx, items []models.OrderItem) error {
	for _, item := range items {
		if item.IsPreorder {
			continue
		}
		var prodName string
		var totalStock int
		var sizesStockStr, sizes string

		err := tx.QueryRow("SELECT name, stock, COALESCE(sizes_stock, '{}'), COALESCE(sizes, '') FROM products WHERE id = $1 FOR UPDATE", item.ProductID).
			Scan(&prodName, &totalStock, &sizesStockStr, &sizes)
		if err != nil {
			return fmt.Errorf("failed to lock product %s: %w", item.ProductID, err)
		}

		// Reject any stock shortfall inside the transaction: DO NOT CLAMP TO 0!
		if totalStock < item.Quantity {
			return fmt.Errorf("insufficient stock for product %s: requested %d, available %d", prodName, item.Quantity, totalStock)
		}

		var sizesStock map[string]int
		if err := json.Unmarshal([]byte(sizesStockStr), &sizesStock); err != nil {
			return fmt.Errorf("read size stock for %s: %w", prodName, err)
		}
		if len(sizesStock) > 0 {
			remaining, exists := sizesStock[item.Size]
			if item.Size == "" || !exists || remaining < item.Quantity {
				return fmt.Errorf("size %s unavailable for %s", item.Size, prodName)
			}
			sizesStock[item.Size] = remaining - item.Quantity
		} else if item.Size != "" || strings.TrimSpace(sizes) != "" {
			found := false
			for _, size := range strings.Split(sizes, ",") {
				if item.Size != "" && strings.TrimSpace(size) == item.Size {
					found = true
					break
				}
			}
			if !found {
				return fmt.Errorf("size %s unavailable for %s", item.Size, prodName)
			}
		}

		newTotalStock := totalStock - item.Quantity

		sizesStockBytes, _ := json.Marshal(sizesStock)
		res, err := tx.Exec("UPDATE products SET stock = $1, sizes_stock = $2 WHERE id = $3 AND stock >= $4", newTotalStock, string(sizesStockBytes), item.ProductID, item.Quantity)
		if err != nil {
			return fmt.Errorf("failed to update stock for product %s: %w", item.ProductID, err)
		}
		rowsAffected, err := res.RowsAffected()
		if err != nil || rowsAffected == 0 {
			return fmt.Errorf("concurrent stock conflict for product %s: insufficient inventory remaining", prodName)
		}
	}
	return nil
}

func reserveOrder(tx *sql.Tx, order *models.Order, couponCode string) error {
	// 1. Lock and update product stocks (SKIP for pending store pickups and all preorder orders)
	isPendingPickup := (order.CheckoutType == "pickup" && order.PaymentMethod == "offline_qr" && order.Status == "pending_payment")

	if !isPendingPickup {
		if err := deductOrderStock(tx, order.Items); err != nil {
			return err
		}
	}

	// 2. Increment coupon usage count if applied (atomic conditional check)
	if couponCode != "" {
		trimmedCode := strings.TrimSpace(couponCode)
		res, err := tx.Exec("UPDATE coupons SET used_count = used_count + 1 WHERE UPPER(TRIM(code)) = UPPER(TRIM($1)) AND is_active = TRUE AND (usage_limit = 0 OR usage_limit IS NULL OR used_count < usage_limit)", trimmedCode)
		if err != nil {
			return fmt.Errorf("failed to update coupon usage: %w", err)
		}
		rowsAffected, err := res.RowsAffected()
		if err != nil || rowsAffected == 0 {
			return fmt.Errorf("coupon %s is unavailable, inactive, or has reached its redemption limit", couponCode)
		}
	}

	return nil
}

func (r *postgresOrderRepo) UpdateOrderStatus(orderID, status, paymentID, tracking, shippedAt, unlockedGift string) error {
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	query := "UPDATE orders SET status = $1"
	args := []interface{}{status}
	argIdx := 2

	if paymentID != "" {
		query += fmt.Sprintf(", razorpay_payment_id = $%d", argIdx)
		args = append(args, paymentID)
		argIdx++
	}
	if tracking != "" {
		query += fmt.Sprintf(", tracking_number = $%d", argIdx)
		args = append(args, tracking)
		argIdx++
	}
	if shippedAt != "" {
		query += fmt.Sprintf(", shipped_at = $%d", argIdx)
		args = append(args, shippedAt)
		argIdx++
	}
	if unlockedGift != "" {
		query += fmt.Sprintf(", unlocked_gift = $%d", argIdx)
		args = append(args, unlockedGift)
		argIdx++
	}

	query += fmt.Sprintf(" WHERE id = $%d", argIdx)
	args = append(args, orderID)

	_, err = tx.Exec(query, args...)
	if err != nil {
		return err
	}

	return tx.Commit()
}

func (r *postgresOrderRepo) GetOrderByRazorpayID(razorpayOrderID string) (*models.Order, error) {
	order, err := scanOrder(r.db.QueryRow(`SELECT `+orderColumns+` FROM orders WHERE razorpay_order_id = $1`, razorpayOrderID))
	if err != nil {
		return nil, err
	}
	return &order, nil
}

func (r *postgresOrderRepo) RecordCapturedPayment(orderID, paymentID string) (string, bool, error) {
	tx, err := r.db.Begin()
	if err != nil {
		return "", false, err
	}
	defer tx.Rollback()

	var status, existingPayment, method string
	err = tx.QueryRow(`SELECT status, COALESCE(razorpay_payment_id, ''), COALESCE(payment_method, 'online')
		FROM orders WHERE id = $1 FOR UPDATE`, orderID).Scan(&status, &existingPayment, &method)
	if err != nil {
		return "", false, fmt.Errorf("lock order for payment: %w", err)
	}
	if method != "online" || paymentID == "" {
		return "", false, fmt.Errorf("order is not payable online")
	}
	if existingPayment == paymentID {
		return status, false, nil
	}
	if existingPayment != "" {
		return "", false, fmt.Errorf("order has a different recorded payment")
	}
	switch status {
	case "pending":
		status = "paid"
	case "cancelled":
		// The cancellation already returned stock. Keep this out of fulfillment.
		status = "payment_review"
	default:
		return "", false, fmt.Errorf("order cannot accept payment in state %s", status)
	}
	if _, err := tx.Exec(`UPDATE orders SET status = $1, razorpay_payment_id = $2 WHERE id = $3`,
		status, paymentID, orderID); err != nil {
		return "", false, fmt.Errorf("record captured payment: %w", err)
	}
	if status == "paid" {
		if err := queuePaidOrder(tx, orderID); err != nil {
			return "", false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return "", false, err
	}
	return status, true, nil
}

func awardOrderSpinTicket(tx *sql.Tx, orderID string) error {
	_, err := tx.Exec(`WITH eligible_order AS (
		SELECT checkout_user_id FROM orders WHERE id = $1 AND spin_tickets_awarded = 0
	), credited AS (
		UPDATE profiles SET available_spins = COALESCE(available_spins, 0) + 1
		WHERE user_id = (SELECT checkout_user_id FROM eligible_order WHERE checkout_user_id <> '') RETURNING user_id
	)
	UPDATE orders SET spin_tickets_awarded = 1 WHERE id = $1 AND EXISTS (SELECT 1 FROM credited)`, orderID)
	if err != nil {
		return fmt.Errorf("award spin ticket for order: %w", err)
	}
	return nil
}

func (r *postgresOrderRepo) SaveOrderGift(orderID, gift string, coupon *models.Coupon) (string, error) {
	tx, err := r.db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var existingGift string
	if err := tx.QueryRow(`SELECT COALESCE(unlocked_gift, '') FROM orders WHERE id = $1 FOR UPDATE`, orderID).
		Scan(&existingGift); err != nil {
		return "", fmt.Errorf("lock order for reward: %w", err)
	}
	if existingGift != "" {
		return existingGift, nil
	}
	if coupon != nil {
		if _, err := tx.Exec(`INSERT INTO coupons (id, code, type, value, min_order, usage_limit, used_count, expiry_date, is_active)
			VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8)`,
			coupon.ID, coupon.Code, coupon.Type, coupon.Value, coupon.MinOrder, coupon.UsageLimit, coupon.ExpiryDate, coupon.IsActive); err != nil {
			return "", fmt.Errorf("insert order reward coupon: %w", err)
		}
	}
	if _, err := tx.Exec(`UPDATE orders SET unlocked_gift = $1 WHERE id = $2`, gift, orderID); err != nil {
		return "", fmt.Errorf("save order reward: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return gift, nil
}

func (r *postgresOrderRepo) CancelPendingOrder(orderID string) error {
	tx, err := r.db.Begin()
	if err != nil {
		return fmt.Errorf("failed to start transaction: %w", err)
	}
	defer tx.Rollback()

	var status, couponCode, checkoutType, paymentMethod, fulfilmentType string
	err = tx.QueryRow(`SELECT status, COALESCE(coupon_code, ''), COALESCE(checkout_type, ''), COALESCE(payment_method, ''), COALESCE(fulfilment_type, '') FROM orders WHERE id = $1 FOR UPDATE`, orderID).
		Scan(&status, &couponCode, &checkoutType, &paymentMethod, &fulfilmentType)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil
		}
		return err
	}

	if status != "pending" && status != "pending_payment" {
		return nil
	}

	rows, err := tx.Query(`SELECT product_id, quantity, COALESCE(size, '') FROM order_items WHERE order_id = $1 AND product_id IS NOT NULL`, orderID)
	if err != nil {
		return err
	}
	defer rows.Close()

	type itemData struct {
		ProductID string
		Quantity  int
		Size      string
	}
	var items []itemData
	for rows.Next() {
		var it itemData
		if err := rows.Scan(&it.ProductID, &it.Quantity, &it.Size); err != nil {
			return err
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()

	isPendingPickup := checkoutType == "pickup" && paymentMethod == "offline_qr"
	isPreorder := fulfilmentType == models.FulfilmentTypePreorderStorePickup || fulfilmentType == models.FulfilmentTypePreorderHomeDelivery
	if !isPendingPickup && !isPreorder {
		for _, item := range items {
			var totalStock int
			var sizesStockStr string
			err := tx.QueryRow("SELECT stock, COALESCE(sizes_stock, '{}') FROM products WHERE id = $1 FOR UPDATE", item.ProductID).
				Scan(&totalStock, &sizesStockStr)
			if err == sql.ErrNoRows {
				// Products deleted after the reservation have no stock to restore.
				continue
			}
			if err != nil {
				return fmt.Errorf("lock product for inventory restoration: %w", err)
			}
			var sizesStock map[string]int
			if err := json.Unmarshal([]byte(sizesStockStr), &sizesStock); err != nil {
				return fmt.Errorf("read size inventory: %w", err)
			}

			if item.Size != "" && len(sizesStock) > 0 {
				if curr, ok := sizesStock[item.Size]; ok {
					sizesStock[item.Size] = curr + item.Quantity
				}
			}
			newTotalStock := totalStock + item.Quantity
			sizesStockBytes, _ := json.Marshal(sizesStock)
			if _, err := tx.Exec("UPDATE products SET stock = $1, sizes_stock = $2 WHERE id = $3", newTotalStock, string(sizesStockBytes), item.ProductID); err != nil {
				return fmt.Errorf("restore inventory: %w", err)
			}
		}
	}

	if couponCode != "" {
		trimmedCode := strings.TrimSpace(couponCode)
		if _, err := tx.Exec("UPDATE coupons SET used_count = GREATEST(0, used_count - 1) WHERE UPPER(TRIM(code)) = UPPER(TRIM($1))", trimmedCode); err != nil {
			return fmt.Errorf("release coupon reservation: %w", err)
		}
	}

	_, err = tx.Exec("UPDATE orders SET status = 'cancelled' WHERE id = $1", orderID)
	if err != nil {
		return err
	}

	return tx.Commit()
}

func (r *postgresOrderRepo) GetPendingDeliveryOrders() ([]models.Order, error) {
	dbRows, err := r.db.Query(`SELECT ` + orderColumns + `
		FROM orders WHERE status = 'paid'
		AND (checkout_type = 'delivery' OR checkout_type = 'hyderabad_instant')
		AND (fulfilment_type IS NULL OR fulfilment_type = '')
		AND TRIM(COALESCE(shipping_address, '')) <> ''`)
	if err != nil {
		return nil, err
	}
	defer dbRows.Close()

	var orders []models.Order
	for dbRows.Next() {
		o, err := scanOrder(dbRows)
		if err == nil {
			items, _ := r.getOrderItems(o)
			o.Items = items
			orders = append(orders, o)
		}
	}
	return orders, nil
}

func (r *postgresOrderRepo) ClaimPendingDeliveryOrders(limit int, orderID string) ([]models.Order, error) {
	if limit <= 0 {
		limit = 50
	}
	query := `
		UPDATE orders
		SET status = 'dispatching', dispatch_started_at = NOW(), dispatch_error = NULL
		WHERE id IN (
			SELECT id FROM orders
			WHERE status = 'paid'
			  AND (checkout_type = 'delivery' OR checkout_type = 'hyderabad_instant')
			  AND (tracking_number IS NULL OR tracking_number = '' OR tracking_number = 'Pending checkout / paid dispatch')
			  AND TRIM(COALESCE(shipping_address, '')) <> ''
			  AND EXISTS (SELECT 1 FROM order_items WHERE order_items.order_id = orders.id)
			  AND (($2 = '' AND COALESCE(fulfilment_type, '') = '')
			       OR ($2 <> '' AND id = $2 AND COALESCE(fulfilment_type, '') IN ('', 'PREORDER_HOME_DELIVERY')))
			ORDER BY created_at ASC
			LIMIT $1
			FOR UPDATE SKIP LOCKED
		)
		RETURNING ` + orderColumns

	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	dbRows, err := tx.Query(query, limit, orderID)
	if err != nil {
		return nil, fmt.Errorf("failed to claim pending delivery orders: %w", err)
	}
	defer dbRows.Close()

	var orders []models.Order
	for dbRows.Next() {
		o, err := scanOrder(dbRows)
		if err != nil {
			return nil, err
		}
		orders = append(orders, o)
	}
	if err := dbRows.Err(); err != nil {
		return nil, err
	}
	for i := range orders {
		items, err := readOrderItems(tx, orders[i])
		if err != nil {
			return nil, fmt.Errorf("load shipment items for %s: %w", orders[i].ID, err)
		}
		if len(items) == 0 {
			return nil, fmt.Errorf("claim shipment for %s: order contains no items", orders[i].ID)
		}
		orders[i].Items = items
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return orders, nil
}

func (r *postgresOrderRepo) FinishDeliveryDispatch(orderID string, startedAt *time.Time, status, tracking, reason string) error {
	err := shipmentUpdateResult(r.db.Exec(`UPDATE orders SET status = $3, dispatch_started_at = NULL,
		dispatch_error = NULLIF($5, ''), tracking_number = COALESCE(NULLIF($4, ''), tracking_number),
		shipped_at = CASE WHEN $3 = 'shipped' THEN $6 ELSE shipped_at END
		WHERE id = $1 AND status = 'dispatching' AND dispatch_started_at = $2`,
		orderID, startedAt, status, tracking, reason, time.Now().UTC().Format(time.RFC3339)))
	if err == ErrInvalidShipmentTransition && status == "shipped" && tracking != "" {
		// A carrier callback may arrive before the booking response is written.
		return shipmentUpdateResult(r.db.Exec(`UPDATE orders SET tracking_number = $2 WHERE id = $1
			AND status IN ('shipped', 'delivered') AND (COALESCE(tracking_number, '') = '' OR tracking_number = $2)`, orderID, tracking))
	}
	return err
}

func (r *postgresOrderRepo) ResolveDeliveryDispatch(orderID, tracking string) error {
	return shipmentUpdateResult(r.db.Exec(`UPDATE orders SET status = CASE WHEN $2 = '' THEN 'paid' ELSE 'shipped' END,
		dispatch_started_at = NULL, dispatch_error = NULL, tracking_number = NULLIF($2, ''),
		shipped_at = CASE WHEN $2 = '' THEN shipped_at ELSE $3 END
		WHERE id = $1 AND checkout_type IN ('delivery', 'hyderabad_instant')
		AND (status = 'dispatch_review' OR (status = 'dispatching' AND
			(dispatch_started_at IS NULL OR dispatch_started_at <= NOW() - INTERVAL '2 minutes')))`,
		orderID, tracking, time.Now().UTC().Format(time.RFC3339)))
}

func (r *postgresOrderRepo) ApplyCarrierTrackingUpdate(orderID, status, tracking, eventTime string) error {
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stamp, parseErr := time.Parse(time.RFC3339Nano, eventTime)
	if parseErr != nil {
		stamp = time.Now()
	}
	if err := shipmentUpdateResult(tx.Exec(`UPDATE orders SET status = $2,
		tracking_number = COALESCE(NULLIF($3, ''), tracking_number),
		shipped_at = COALESCE(NULLIF(shipped_at, ''), $4), dispatch_started_at = NULL, dispatch_error = NULL
		WHERE id = $1 AND checkout_type IN ('delivery', 'hyderabad_instant')
		AND ($3='' OR COALESCE(tracking_number,'') IN ('','Pending checkout / paid dispatch',$3))
 AND COALESCE(fulfilment_type, '') <> 'PREORDER_STORE_PICKUP'
		AND (status IN ('paid', 'dispatching', 'dispatch_review', 'shipped') OR (status = 'delivered' AND $2 = 'delivered'))`,
		orderID, status, tracking, stamp.UTC().Format(time.RFC3339Nano))); err != nil {
		return err
	}
	if status == "delivered" && parseErr == nil {
		var waybill string
		if err := tx.QueryRow("SELECT COALESCE(tracking_number,'') FROM orders WHERE id=$1", orderID).Scan(&waybill); err != nil {
			return err
		}
		if waybill != "" && waybill != "Pending checkout / paid dispatch" {
			if err := recordShipmentEvent(tx, orderID, waybill, models.ShipmentEvent{Status: status, OccurredAt: stamp}); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

func (r *postgresOrderRepo) RecordShipmentEvent(orderID, tracking string, event models.ShipmentEvent) error {
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := recordShipmentEvent(tx, orderID, tracking, event); err != nil {
		return err
	}
	return tx.Commit()
}

func recordShipmentEvent(tx *sql.Tx, orderID, tracking string, event models.ShipmentEvent) error {
	var createdAt string
	err := tx.QueryRow(`SELECT COALESCE(created_at, '') FROM orders
		WHERE id = $1 AND tracking_number = $2 AND checkout_type IN ('delivery','hyderabad_instant')
		AND COALESCE(fulfilment_type, '') <> 'PREORDER_STORE_PICKUP' FOR UPDATE`, orderID, tracking).Scan(&createdAt)
	if err == sql.ErrNoRows {
		return ErrInvalidShipmentTransition
	}
	if err != nil {
		return err
	}
	placedAt, parseErr := time.Parse(time.RFC3339Nano, createdAt)
	if event.Status == "delivered" && (event.OccurredAt.After(time.Now()) || (parseErr == nil && event.OccurredAt.Before(placedAt))) {
		return ErrInvalidShipmentTransition
	}
	if _, err := tx.Exec(`INSERT INTO order_tracking_events (order_id, status, occurred_at, location)
		VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, orderID, event.Status, event.OccurredAt, event.Location); err != nil {
		return err
	}
	if event.Status == "delivered" && parseErr == nil {
		_, err := tx.Exec(`UPDATE orders SET
			delivery_time_conflict = delivery_time_conflict OR (
				delivered_at IS NOT NULL AND (delivered_at AT TIME ZONE 'Asia/Kolkata')::date <> ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
			),
			delivery_time_source = COALESCE(delivery_time_source, 'delhivery'),
			delivered_at = COALESCE(delivered_at, $2)
			WHERE id = $1`, orderID, event.OccurredAt)
		if err != nil {
			return err
		}
	}
	return nil
}

func (r *postgresOrderRepo) ConfirmInstantDelivery(ctx context.Context, id, actor string, delivered time.Time) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var created string
	var existing *time.Time
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(created_at,''), delivered_at FROM orders WHERE id=$1
 AND checkout_type='hyderabad_instant' AND (status='dispatched_instant' OR
 (status='paid' AND COALESCE(tracking_number,'') IN ('','Pending checkout / paid dispatch') AND dispatch_started_at IS NULL) OR
 (status='delivered' AND delivery_time_source='staff')) FOR UPDATE`, id).Scan(&created, &existing)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrInvalidShipmentTransition
	}
	if err != nil {
		return err
	}
	placed, err := time.Parse(time.RFC3339Nano, created)
	delivered = delivered.UTC().Truncate(time.Microsecond)
	if err != nil || actor == "" || delivered.Before(placed) || delivered.After(time.Now()) {
		return ErrInvalidShipmentTransition
	}
	if existing != nil {
		if !existing.Equal(delivered) {
			return ErrInvalidShipmentTransition
		}
		return tx.Commit()
	}
	_, err = tx.ExecContext(ctx, `UPDATE orders SET status='delivered',delivered_at=$2,delivery_time_source='staff',delivery_confirmed_by=$3 WHERE id=$1`, id, delivered, actor)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (r *postgresOrderRepo) ClaimTrackingOrders() ([]models.Order, error) {
	rows, err := r.db.Query(`UPDATE orders SET tracking_checked_at = NOW() WHERE id IN (
		SELECT id FROM orders WHERE checkout_type IN ('delivery','hyderabad_instant') AND status IN ('shipped', 'delivered')
		AND COALESCE(tracking_number, '') NOT IN ('', 'DUMMY_TRACKING', 'DLV_UPDATE', 'DELHIVERY_DISPATCHED', 'Pending checkout / paid dispatch')
		AND (tracking_checked_at IS NULL OR tracking_checked_at < NOW() - INTERVAL '30 minutes')
		AND COALESCE((SELECT e.status FROM order_tracking_events e WHERE e.order_id = orders.id
			ORDER BY e.occurred_at DESC, e.status DESC LIMIT 1), '') NOT IN ('delivered', 'returned')
		ORDER BY tracking_checked_at NULLS FIRST, id LIMIT 50 FOR UPDATE SKIP LOCKED
	) RETURNING id, tracking_number`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var orders []models.Order
	for rows.Next() {
		var order models.Order
		if err := rows.Scan(&order.ID, &order.TrackingNumber); err != nil {
			return nil, err
		}
		orders = append(orders, order)
	}
	return orders, rows.Err()
}

func shipmentUpdateResult(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return ErrInvalidShipmentTransition
	}
	return nil
}

// ConfirmPreorderPickup marks a preorder store pickup order as COLLECTED.
// Idempotent: returns ErrAlreadyCollected if already collected (caller treats as success).
func (r *postgresOrderRepo) ConfirmPreorderPickup(orderID, adminEmail, notes string) error {
	tx, err := r.db.Begin()
	if err != nil {
		return fmt.Errorf("failed to start transaction: %w", err)
	}
	defer tx.Rollback()

	var status, fulfilmentType string
	err = tx.QueryRow(
		`SELECT status, COALESCE(fulfilment_type, '') FROM orders WHERE id = $1 FOR UPDATE`, orderID,
	).Scan(&status, &fulfilmentType)
	if err == sql.ErrNoRows {
		return fmt.Errorf("order not found")
	}
	if err != nil {
		return err
	}

	if fulfilmentType != models.FulfilmentTypePreorderStorePickup {
		return fmt.Errorf("order is not a preorder store pickup order")
	}

	if status == models.PreorderStatusCollected {
		return ErrAlreadyCollected
	}

	if status != models.PreorderStatusReadyForPickup && status != models.PreorderStatusAwaitingPickup {
		return fmt.Errorf("order must be in READY_FOR_PICKUP status to confirm collection (current: %s)", status)
	}

	now := time.Now().Format(time.RFC3339)

	_, err = tx.Exec(
		`UPDATE orders SET status = $1, pickup_collected_at = $2, pickup_collected_by = $3 WHERE id = $4`,
		models.PreorderStatusCollected, now, adminEmail, orderID,
	)
	if err != nil {
		return fmt.Errorf("failed to update order: %w", err)
	}

	_, err = tx.Exec(
		`INSERT INTO preorder_pickup_audit (order_id, action, performed_by, performed_at, notes) VALUES ($1, $2, $3, $4, $5)`,
		orderID, "COLLECTED", adminEmail, now, notes,
	)
	if err != nil {
		return fmt.Errorf("failed to insert audit entry: %w", err)
	}

	if err := enqueueOrderJobs(tx, orderID, "preorder_collected_email"); err != nil {
		return err
	}

	return tx.Commit()
}

// MarkPreorderPickupReady transitions a preorder store pickup order to READY_FOR_PICKUP.
func (r *postgresOrderRepo) MarkPreorderPickupReady(orderID string) error {
	tx, err := r.db.Begin()
	if err != nil {
		return fmt.Errorf("failed to start transaction: %w", err)
	}
	defer tx.Rollback()

	var status, fulfilmentType string
	err = tx.QueryRow(
		`SELECT status, COALESCE(fulfilment_type, '') FROM orders WHERE id = $1 FOR UPDATE`, orderID,
	).Scan(&status, &fulfilmentType)
	if err == sql.ErrNoRows {
		return fmt.Errorf("order not found")
	}
	if err != nil {
		return err
	}

	if fulfilmentType != models.FulfilmentTypePreorderStorePickup {
		return fmt.Errorf("order is not a preorder store pickup order")
	}

	// Idempotent
	if status == models.PreorderStatusReadyForPickup {
		if err := enqueueOrderJobs(tx, orderID, "preorder_ready_email"); err != nil {
			return err
		}
		return tx.Commit()
	}
	if status == models.PreorderStatusCollected {
		return nil
	}
	if status != "paid" && status != models.PreorderStatusAwaitingPickup {
		return ErrInvalidPreorderStatus
	}

	now := time.Now().Format(time.RFC3339)

	_, err = tx.Exec(
		`UPDATE orders SET status = $1 WHERE id = $2`,
		models.PreorderStatusReadyForPickup, orderID,
	)
	if err != nil {
		return fmt.Errorf("failed to update order status: %w", err)
	}

	_, err = tx.Exec(
		`INSERT INTO preorder_pickup_audit (order_id, action, performed_by, performed_at, notes) VALUES ($1, $2, $3, $4, $5)`,
		orderID, "READY_FOR_PICKUP", "admin", now, "",
	)
	if err != nil {
		return fmt.Errorf("failed to insert audit entry: %w", err)
	}

	if err := enqueueOrderJobs(tx, orderID, "preorder_ready_email"); err != nil {
		return err
	}
	return tx.Commit()
}

// MarkAllPreorderPickupReady transitions all eligible store pickup preorder orders to READY_FOR_PICKUP.
func (r *postgresOrderRepo) MarkAllPreorderPickupReady() (int, error) {
	tx, err := r.db.Begin()
	if err != nil {
		return 0, fmt.Errorf("failed to start transaction: %w", err)
	}
	defer tx.Rollback()

	rows, err := tx.Query(`
		SELECT id FROM orders 
		WHERE fulfilment_type = 'PREORDER_STORE_PICKUP' 
		  AND status IN ('paid', 'AWAITING_PICKUP')
		FOR UPDATE
	`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	var orderIDs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return 0, err
		}
		orderIDs = append(orderIDs, id)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	rows.Close()

	if len(orderIDs) == 0 {
		return 0, nil
	}

	now := time.Now().Format(time.RFC3339)
	for _, id := range orderIDs {
		_, err = tx.Exec(`UPDATE orders SET status = $1 WHERE id = $2`, models.PreorderStatusReadyForPickup, id)
		if err != nil {
			return 0, fmt.Errorf("failed to update order %s: %w", id, err)
		}
		_, err = tx.Exec(
			`INSERT INTO preorder_pickup_audit (order_id, action, performed_by, performed_at, notes) VALUES ($1, $2, $3, $4, $5)`,
			id, "READY_FOR_PICKUP", "admin (bulk)", now, "Bulk marked ready for pickup",
		)
		if err != nil {
			return 0, fmt.Errorf("failed to insert audit for %s: %w", id, err)
		}
		if err := enqueueOrderJobs(tx, id, "preorder_ready_email"); err != nil {
			return 0, err
		}
	}

	if err := tx.Commit(); err != nil {
		return 0, err
	}

	return len(orderIDs), nil
}

// MarkPickupNotificationSent atomically sets pickup_notification_sent = TRUE.
func (r *postgresOrderRepo) MarkPickupNotificationSent(orderID string) error {
	_, err := r.db.Exec(`UPDATE orders SET pickup_notification_sent = TRUE WHERE id = $1`, orderID)
	return err
}

// GetPreorderPickupOrders returns preorder orders filtered by fulfilment type or pickup status.
func (r *postgresOrderRepo) GetPreorderPickupOrders(filter string) ([]models.Order, error) {
	baseQuery := `SELECT ` + orderColumns + `
		FROM orders WHERE fulfilment_type IN ('PREORDER_HOME_DELIVERY', 'PREORDER_STORE_PICKUP')`

	switch filter {
	case "store_pickup":
		baseQuery += " AND fulfilment_type = 'PREORDER_STORE_PICKUP'"
	case "home_delivery":
		baseQuery += " AND fulfilment_type = 'PREORDER_HOME_DELIVERY'"
	case "awaiting_pickup":
		baseQuery += " AND fulfilment_type = 'PREORDER_STORE_PICKUP' AND status IN ('paid', 'AWAITING_PICKUP', 'preorder_production', 'preorder_quality_check')"
	case "ready_for_pickup":
		baseQuery += " AND fulfilment_type = 'PREORDER_STORE_PICKUP' AND status = 'READY_FOR_PICKUP'"
	}
	baseQuery += " ORDER BY created_at DESC"

	dbRows, err := r.db.Query(baseQuery)
	if err != nil {
		return nil, err
	}
	defer dbRows.Close()

	var orders []models.Order
	for dbRows.Next() {
		o, err := scanOrder(dbRows)
		if err == nil {
			orders = append(orders, o)
		}
	}
	dbRows.Close()

	for i := range orders {
		items, _ := r.getOrderItems(orders[i])
		orders[i].Items = items
	}

	return orders, nil
}

// GetPreorderPickupAudit returns the audit trail for a preorder pickup order.
func (r *postgresOrderRepo) GetPreorderPickupAudit(orderID string) ([]models.PreorderPickupAuditEntry, error) {
	dbRows, err := r.db.Query(
		`SELECT id, order_id, action, performed_by, performed_at, COALESCE(notes, '')
		 FROM preorder_pickup_audit WHERE order_id = $1 ORDER BY performed_at ASC`, orderID,
	)
	if err != nil {
		return nil, err
	}
	defer dbRows.Close()

	var entries []models.PreorderPickupAuditEntry
	for dbRows.Next() {
		var e models.PreorderPickupAuditEntry
		if err := dbRows.Scan(&e.ID, &e.OrderID, &e.Action, &e.PerformedBy, &e.PerformedAt, &e.Notes); err == nil {
			entries = append(entries, e)
		}
	}
	return entries, nil
}

// AddressReminderTask identifies a paid delivery order needing a follow-up street address reminder.
type AddressReminderTask struct {
	Order          models.Order
	ReminderNumber int
	Attempt        int
}

// OrderAddressStore persists post-payment shipping address updates and claims reminder candidates.
type OrderAddressStore interface {
	UpdateOrderShippingAddress(orderID, shippingName, shippingPhone, shippingAddress, shippingCity, shippingState string) error
	ClaimOrdersNeedingAddressReminder(limit int, firstCutoff, secondCutoff time.Time) ([]AddressReminderTask, error)
	FinishAddressReminder(task AddressReminderTask, sent bool) error
}

var ErrShippingAddressConflict = errors.New("shipping address can no longer be edited")

func (r *postgresOrderRepo) UpdateOrderShippingAddress(orderID, shippingName, shippingPhone, shippingAddress, shippingCity, shippingState string) error {
	res, err := r.db.Exec(
		`UPDATE orders
		 SET shipping_name = $2,
		     shipping_phone = $3,
		     shipping_address = $4,
		     shipping_city = $5,
		     shipping_state = $6
		 WHERE id = $1
          AND checkout_type IN ('delivery', 'hyderabad_instant')
          AND COALESCE(fulfilment_type, '') <> 'PREORDER_STORE_PICKUP'
          AND lower(status) NOT IN ('cancelled','payment_failed','dispatching','shipped','delivered','dispatched_instant','picked_up','collected','ready_for_pickup','refunded')
          AND COALESCE(tracking_number, '') IN ('', 'Pending checkout / paid dispatch')`,
		orderID, shippingName, shippingPhone, shippingAddress, shippingCity, shippingState,
	)
	if err != nil {
		return err
	}
	rows, err := res.RowsAffected()
	if err == nil && rows == 0 {
		return ErrShippingAddressConflict
	}
	return err
}

func (r *postgresOrderRepo) ClaimOrdersNeedingAddressReminder(limit int, firstCutoff, secondCutoff time.Time) ([]AddressReminderTask, error) {
	if limit <= 0 {
		limit = 25
	}
	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	query := `
		WITH candidates AS (
			SELECT id, COALESCE(address_reminder_count, 0) AS prev_count
			FROM orders
			WHERE status = 'paid'
			  AND (checkout_type = 'delivery' OR checkout_type = 'hyderabad_instant')
			  AND COALESCE(fulfilment_type, '') IN ('', 'PREORDER_HOME_DELIVERY')
			  AND TRIM(COALESCE(shipping_address, '')) = ''
			  AND COALESCE(customer_email, '') <> ''
              AND NOT EXISTS (SELECT 1 FROM order_confirmation_jobs j WHERE j.order_id=orders.id
                AND j.kind='address_reminder_' || (COALESCE(address_reminder_count,0)+1)::text
                AND (j.completed_at IS NOT NULL OR j.available_at > now()))
			  AND (
			      (COALESCE(address_reminder_count, 0) = 0
			       AND created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
			       AND created_at::timestamptz <= $2)
			      OR
			      (COALESCE(address_reminder_count, 0) = 1
			       AND last_address_reminder_at IS NOT NULL
			       AND last_address_reminder_at <= $3)
			  )
			ORDER BY created_at ASC
			LIMIT $1
			FOR UPDATE SKIP LOCKED
		),
        claimed AS (
            INSERT INTO order_confirmation_jobs(order_id,kind,attempts,available_at)
            SELECT id,'address_reminder_' || (prev_count+1)::text,1,now()+interval '10 minutes' FROM candidates
            ON CONFLICT (order_id,kind) DO UPDATE SET attempts=order_confirmation_jobs.attempts+1,
                available_at=EXCLUDED.available_at
            WHERE order_confirmation_jobs.completed_at IS NULL AND order_confirmation_jobs.available_at<=now()
            RETURNING order_id,attempts
        )
        SELECT o.id, o.checkout_user_id, o.customer_email, o.total_amount, o.discount_amt, o.coupon_code, o.status, o.created_at,
				COALESCE(o.razorpay_order_id, ''), COALESCE(o.razorpay_payment_id, ''),
				COALESCE(o.tracking_number, ''), COALESCE(o.shipped_at, ''), COALESCE(o.unlocked_gift, ''),
				COALESCE(o.shipping_name, ''), COALESCE(o.shipping_phone, ''), COALESCE(o.shipping_address, ''),
				COALESCE(o.shipping_city, ''), COALESCE(o.shipping_state, ''), COALESCE(o.shipping_zip_code, ''),
				COALESCE(o.checkout_type, ''), COALESCE(o.payment_method, ''),
				COALESCE(o.fulfilment_type, ''), COALESCE(o.pickup_location_snapshot, ''),
				COALESCE(o.pickup_collected_at, ''), COALESCE(o.pickup_collected_by, ''), COALESCE(o.pickup_notification_sent, FALSE),
				o.dispatch_started_at, COALESCE(o.dispatch_error, ''), COALESCE(o.spin_tickets_awarded, 0),
				COALESCE(o.address_reminder_count, 0)+1, c.attempts
        FROM claimed c JOIN orders o ON o.id=c.order_id`

	rows, err := tx.Query(query, limit, firstCutoff.UTC(), secondCutoff.UTC())
	if err != nil {
		return nil, fmt.Errorf("claim address reminders: %w", err)
	}
	defer rows.Close()

	var tasks []AddressReminderTask
	for rows.Next() {
		var o models.Order
		var reminderNum, attempt int
		if err := rows.Scan(
			&o.ID, &o.CheckoutUserID, &o.CustomerEmail, &o.TotalAmount, &o.DiscountAmt, &o.CouponCode, &o.Status, &o.CreatedAt,
			&o.RazorpayOrderID, &o.RazorpayPaymentID, &o.TrackingNumber, &o.ShippedAt, &o.UnlockedGift,
			&o.ShippingName, &o.ShippingPhone, &o.ShippingAddress, &o.ShippingCity, &o.ShippingState, &o.ShippingZIPCode,
			&o.CheckoutType, &o.PaymentMethod,
			&o.FulfilmentType, &o.PickupLocationSnapshot, &o.PickupCollectedAt, &o.PickupCollectedBy, &o.PickupNotificationSent,
			&o.DispatchStartedAt, &o.DispatchError, &o.SpinTicketsAwarded,
			&reminderNum, &attempt,
		); err != nil {
			return nil, fmt.Errorf("scan address reminder candidate: %w", err)
		}
		tasks = append(tasks, AddressReminderTask{Order: o, ReminderNumber: reminderNum, Attempt: attempt})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range tasks {
		items, err := readOrderItems(tx, tasks[i].Order)
		if err == nil {
			tasks[i].Order.Items = items
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return tasks, nil
}

func (r *postgresOrderRepo) FinishAddressReminder(task AddressReminderTask, sent bool) error {
	if !sent {
		return nil
	} // An unsuccessful send becomes claimable after the lease.
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id string
	if err := tx.QueryRow("SELECT id FROM orders WHERE id=$1 FOR UPDATE", task.Order.ID).Scan(&id); err != nil {
		return err
	}
	_, err = tx.Exec(`WITH finished AS (
        UPDATE order_confirmation_jobs SET completed_at = now()
        WHERE order_id=$1 AND kind=$2 AND attempts=$3 AND completed_at IS NULL
        RETURNING order_id
    )
    UPDATE orders SET address_reminder_count=$4,last_address_reminder_at=now()
    WHERE id IN (SELECT order_id FROM finished)`, id, fmt.Sprintf("address_reminder_%d", task.ReminderNumber), task.Attempt, task.ReminderNumber)
	if err != nil {
		return err
	}
	return tx.Commit()
}

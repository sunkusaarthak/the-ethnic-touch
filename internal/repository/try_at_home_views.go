package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"ethnictouch/internal/models"
)

func (r *TryAtHomeRepository) Items(ctx context.Context, uid, orderID string, itemID int64) ([]models.TryAtHomeItem, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT i.id, t.id, COALESCE(t.request_type, 'ORDER_ADDON'), COALESCE(t.status, 'BOOKED'),
		COALESCE(t.order_id, ''), COALESCE(t.customer_email, ''),
		COALESCE(t.shipping_name, ''), COALESCE(t.shipping_phone, ''),
		COALESCE(t.shipping_address, ''), COALESCE(t.shipping_city, ''),
		COALESCE(t.shipping_state, ''), COALESCE(t.shipping_zip_code, ''),
		t.shipping_lat, t.shipping_lng,
		t.ticket_id, COALESCE(t.ticket_refunded, FALSE),
		i.product_id, i.colour, i.size, i.name, i.sku,
		i.image_url, i.product_path, i.price_paise, i.status, i.condition, i.created_at, i.handed_over_at,
		i.handed_over_at + INTERVAL '48 hours', COALESCE(i.sale_order_id, ''), COALESCE(i.pending_order_id, ''),
		COALESCE(p.status, ''),
		CASE WHEN COALESCE(t.request_type, 'ORDER_ADDON') = 'STANDALONE' THEN
			i.status = 'DELIVERED_FOR_TRY_ON' AND COALESCE(i.handed_over_at > NOW() - INTERVAL '48 hours', FALSE)
		ELSE
			NOT t.refunded AND i.status IN ('DELIVERED_FOR_TRY_ON', 'PURCHASE_PENDING')
				AND COALESCE(i.handed_over_at > NOW() - INTERVAL '48 hours', FALSE)
				AND (i.status = 'PURCHASE_PENDING' OR EXISTS (
					SELECT 1 FROM try_at_home_variants v JOIN products l ON l.id = v.product_id
					WHERE v.product_id = i.product_id AND v.colour = i.colour AND v.size = i.size
						AND v.enabled AND LOWER(TRIM(l.color)) = v.colour AND NOT COALESCE(l.is_preorder, FALSE)
				))
		END,
		CASE WHEN COALESCE(t.request_type, 'ORDER_ADDON') = 'STANDALONE' THEN 0
			WHEN p.receipt IS NOT NULL AND p.status <> 'closed' THEN p.credit_paise
			WHEN t.credit_selection_id IS NULL AND NOT t.refunded THEN 7900 ELSE 0 END
		FROM try_at_home_items i JOIN try_at_home_checkouts t ON t.id = i.checkout_id
		LEFT JOIN LATERAL (SELECT * FROM try_at_home_payments WHERE item_id = i.id
			ORDER BY created_at DESC LIMIT 1) p ON TRUE
		WHERE ($1 = '' OR t.uid = $1) AND ($2 = '' OR t.order_id = $2 OR t.id = $2) AND ($3 = 0 OR i.id = $3)
		ORDER BY i.created_at DESC, i.id LIMIT 200`, uid, orderID, itemID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []models.TryAtHomeItem{}
	for rows.Next() {
		var item models.TryAtHomeItem
		var lat, lng sql.NullFloat64
		if err := rows.Scan(
			&item.ID, &item.CheckoutID, &item.RequestType, &item.CheckoutStatus,
			&item.OrderID, &item.CustomerEmail,
			&item.ShippingName, &item.ShippingPhone, &item.ShippingAddress, &item.ShippingCity, &item.ShippingState, &item.ShippingZIPCode,
			&lat, &lng,
			&item.TicketID, &item.TicketRefunded,
			&item.ProductID, &item.Colour, &item.Size, &item.Name,
			&item.SKU, &item.ImageURL, &item.Path, &item.PricePaise, &item.Status, &item.Condition, &item.CreatedAt, &item.HandedOverAt,
			&item.ExpiresAt, &item.SaleOrderID, &item.PendingOrderID, &item.PaymentStatus, &item.CanBuy, &item.CreditPaise,
		); err != nil {
			return nil, err
		}
		if lat.Valid && lng.Valid {
			lv, gv := lat.Float64, lng.Float64
			item.ShippingLat = &lv
			item.ShippingLng = &gv
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

type TryAtHomeAuditEntry struct {
	ItemID  int64           `json:"itemId"`
	Actor   string          `json:"actor"`
	Action  string          `json:"action"`
	Details json.RawMessage `json:"details"`
	Date    time.Time       `json:"date"`
}

func (r *TryAtHomeRepository) Audit(ctx context.Context, orderID string) ([]TryAtHomeAuditEntry, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT COALESCE(a.item_id, 0), a.actor, a.action, a.details, a.occurred_at
		FROM try_at_home_audit a LEFT JOIN try_at_home_checkouts t ON t.id = a.checkout_id
		WHERE ($1 <> '' AND (t.order_id = $1 OR t.id = $1)) OR ($1 = '' AND a.checkout_id IS NULL)
		ORDER BY a.id DESC LIMIT 200`, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := []TryAtHomeAuditEntry{}
	for rows.Next() {
		var entry TryAtHomeAuditEntry
		if err := rows.Scan(&entry.ItemID, &entry.Actor, &entry.Action, &entry.Details, &entry.Date); err != nil {
			return nil, err
		}
		entries = append(entries, entry)
	}
	return entries, rows.Err()
}

type TryAtHomeReport struct {
	Selections        int64   `json:"selections"`
	Orders            int64   `json:"orders"`
	Conversions       int64   `json:"conversions"`
	AverageItems      float64 `json:"averageItems"`
	ConversionRate    float64 `json:"conversionRate"`
	FeePaise          int64   `json:"feePaise"`
	MerchandisePaise  int64   `json:"merchandisePaise"`
	CreditPaise       int64   `json:"creditPaise"`
	RefundPaise       int64   `json:"refundPaise"`
	DeliveryPaise     int64   `json:"deliveryPaise"`
	HandlingPaise     int64   `json:"handlingPaise"`
	Damaged           int64   `json:"damaged"`
	Missing           int64   `json:"missing"`
	Cancelled         int64   `json:"cancelled"`
	Expired           int64   `json:"expired"`
	FailedPayments    int64   `json:"failedPayments"`
	ContributionPaise *int64  `json:"contributionPaise"`
}

func (r *TryAtHomeRepository) Report(ctx context.Context) (TryAtHomeReport, error) {
	var report TryAtHomeReport
	var unitCost, missingCosts int64
	err := r.db.QueryRowContext(ctx, `WITH items AS (
		SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'CONVERTED_TO_PURCHASE') AS converted,
			COUNT(*) FILTER (WHERE status = 'DAMAGED') AS damaged, COUNT(*) FILTER (WHERE status = 'MISSING') AS missing,
			COUNT(*) FILTER (WHERE status = 'CANCELLED') AS cancelled, COUNT(*) FILTER (WHERE status = 'EXPIRED') AS expired,
			COALESCE(SUM(unit_cost_paise) FILTER (WHERE status IN ('CONVERTED_TO_PURCHASE', 'DAMAGED', 'MISSING')), 0) AS unit_cost,
			COUNT(*) FILTER (WHERE status IN ('CONVERTED_TO_PURCHASE', 'DAMAGED', 'MISSING') AND unit_cost_paise IS NULL) AS missing_costs
		FROM try_at_home_items
	), orders AS (
		SELECT COUNT(*) AS total,
			COUNT(*) FILTER (WHERE COALESCE(t.request_type, 'ORDER_ADDON') = 'ORDER_ADDON' AND COALESCE(o.razorpay_payment_id, '') <> '') * 7900 AS fee,
			COALESCE(SUM(t.delivery_cost_paise), 0) AS delivery, COALESCE(SUM(t.handling_cost_paise), 0) AS handling
		FROM try_at_home_checkouts t LEFT JOIN orders o ON o.id = t.order_id
		WHERE t.submitted_at IS NOT NULL
	), payments AS (
		SELECT COALESCE(SUM(p.price_paise) FILTER (WHERE i.sale_order_id IS NOT NULL AND p.status IN ('paid', 'refunded')), 0)
			+ COALESCE((
				SELECT SUM(i2.price_paise)
				FROM try_at_home_items i2
				JOIN orders o2 ON o2.id = i2.sale_order_id
				WHERE i2.status = 'CONVERTED_TO_PURCHASE'
				  AND o2.status IN ('paid', 'delivered', 'picked_up', 'COLLECTED')
				  AND NOT EXISTS (
					SELECT 1 FROM try_at_home_payments p2
					WHERE p2.item_id = i2.id AND p2.status IN ('paid', 'refunded')
				  )
			), 0) AS merchandise,
			COALESCE(SUM(p.credit_paise) FILTER (WHERE i.sale_order_id IS NOT NULL AND p.status IN ('paid', 'refunded')), 0) AS credit,
			(SELECT COUNT(*) FROM try_at_home_payment_failures) AS failed
		FROM try_at_home_payments p JOIN try_at_home_items i ON i.id = p.item_id
	)
	SELECT items.total, orders.total, items.converted, orders.fee, payments.merchandise, payments.credit,
		COALESCE((SELECT SUM(amount_paise) FROM try_at_home_refunds WHERE item_id IS NOT NULL), 0),
		orders.delivery, orders.handling, items.damaged, items.missing, items.cancelled, items.expired,
		payments.failed, items.unit_cost, items.missing_costs
	FROM items CROSS JOIN orders CROSS JOIN payments`).
		Scan(&report.Selections, &report.Orders, &report.Conversions, &report.FeePaise, &report.MerchandisePaise,
			&report.CreditPaise, &report.RefundPaise, &report.DeliveryPaise, &report.HandlingPaise,
			&report.Damaged, &report.Missing, &report.Cancelled, &report.Expired, &report.FailedPayments, &unitCost, &missingCosts)
	if err != nil {
		return report, err
	}
	if report.Orders > 0 {
		report.AverageItems = float64(report.Selections) / float64(report.Orders)
	}
	if report.Selections > 0 {
		report.ConversionRate = float64(report.Conversions) / float64(report.Selections)
	}
	if missingCosts == 0 {
		contribution := report.FeePaise + report.MerchandisePaise - report.CreditPaise - report.RefundPaise -
			report.DeliveryPaise - report.HandlingPaise - unitCost
		report.ContributionPaise = &contribution
	}
	return report, nil
}

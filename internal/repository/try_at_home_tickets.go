package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strings"
	"time"

	"ethnictouch/internal/models"
)

var (
	ErrTryOnNoTickets = errors.New("No active Try-on tickets available. Order kurtis for more try-ons!")
)

type TryOnTicketReminder struct {
	TicketID  int64
	UserID    string
	Email     string
	FullName  string
	ExpiresAt time.Time
}

type TryAtHomeItemReminder struct {
	CheckoutID string
	UserID     string
	Email      string
	FullName   string
	ItemIDs    []int64
	Items      []models.TryAtHomeItem
	ExpiresAt  time.Time
}

func (r *TryAtHomeRepository) EnsureStarterTicket(ctx context.Context, userID string) error {
	if strings.TrimSpace(userID) == "" {
		return nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var granted bool
	err = tx.QueryRowContext(ctx, `
		UPDATE profiles
		SET try_on_starter_granted = TRUE
		WHERE user_id = $1 AND COALESCE(try_on_starter_granted, FALSE) = FALSE
		RETURNING TRUE
	`, userID).Scan(&granted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if granted {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO try_on_tickets (user_id, source, status, expires_at)
			VALUES ($1, 'starter', 'available', NOW() + INTERVAL '30 days')
			ON CONFLICT DO NOTHING
		`, userID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (r *TryAtHomeRepository) ExpireTickets(ctx context.Context) error {
	_, err := r.db.ExecContext(ctx, `
		UPDATE try_on_tickets
		SET status = 'expired'
		WHERE status = 'available' AND expires_at <= NOW()
	`)
	return err
}

func (r *TryAtHomeRepository) Summary(ctx context.Context, userID string, allowedAreas []string, radiusKM int, enabled bool) (models.TryAtHomeSummary, error) {
	summary := models.TryAtHomeSummary{
		Enabled:       enabled,
		MaxPerTicket:  models.TryAtHomeMaxPerTicket,
		RadiusKM:      radiusKM,
		AllowedAreas:  allowedAreas,
		Tickets:       []models.TryOnTicket{},
		EarnedTickets: []models.TryOnTicket{},
	}
	_ = r.EnsureStarterTicket(ctx, userID)
	_ = r.ExpireTickets(ctx)

	_ = r.db.QueryRowContext(ctx, `SELECT COALESCE(try_on_starter_granted, FALSE) FROM profiles WHERE user_id = $1`, userID).
		Scan(&summary.StarterGranted)

	rows, err := r.db.QueryContext(ctx, `
		SELECT id, source, COALESCE(source_order_id, ''), status, COALESCE(checkout_id, ''), issued_at, expires_at, used_at
		FROM try_on_tickets
		WHERE user_id = $1
		ORDER BY (status = 'available') DESC, expires_at ASC, id DESC
		LIMIT 100
	`, userID)
	if err != nil {
		return summary, err
	}
	defer rows.Close()

	now := time.Now()
	for rows.Next() {
		var t models.TryOnTicket
		if err := rows.Scan(&t.ID, &t.Source, &t.SourceOrderID, &t.Status, &t.CheckoutID, &t.IssuedAt, &t.ExpiresAt, &t.UsedAt); err != nil {
			return summary, err
		}
		if t.Status == "available" && t.ExpiresAt.After(now) {
			summary.AvailableCount++
			if summary.NextExpiringAt == nil || t.ExpiresAt.Before(*summary.NextExpiringAt) {
				exp := t.ExpiresAt
				summary.NextExpiringAt = &exp
			}
		}
		summary.Tickets = append(summary.Tickets, t)
		if t.Source == "order" {
			summary.EarnedTickets = append(summary.EarnedTickets, t)
		}
	}
	return summary, rows.Err()
}

func (r *TryAtHomeRepository) AvailableTicketCount(ctx context.Context, userID string) (int, error) {
	_ = r.EnsureStarterTicket(ctx, userID)
	var count int
	err := r.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM try_on_tickets
		WHERE user_id = $1 AND status = 'available' AND expires_at > NOW()
	`, userID).Scan(&count)
	return count, err
}

// ValidateStandaloneItems checks requested cart items against live storefront products.
// Allows up to 2 total units including duplicates of the same product + size.
func (r *TryAtHomeRepository) ValidateStandaloneItems(ctx context.Context, items []models.TryAtHomeCartItemInput) ([]models.TryAtHomeCatalogItem, int, error) {
	type key struct {
		productID string
		size      string
	}
	needed := map[key]int{}
	totalUnits := 0
	var expandedKeys []key
	for _, it := range items {
		pid := strings.TrimSpace(it.ProductID)
		sz := strings.TrimSpace(it.Size)
		qty := it.Quantity
		if qty <= 0 {
			qty = 1
		}
		if pid == "" {
			return nil, totalUnits, errors.New("Select a valid product for Try at Home.")
		}
		totalUnits += qty
		k := key{productID: pid, size: sz}
		needed[k] += qty
		for i := 0; i < qty; i++ {
			expandedKeys = append(expandedKeys, k)
		}
	}
	if totalUnits == 0 {
		return nil, 0, errors.New("Select 1 or 2 kurtis from your cart for Try at Home.")
	}
	if totalUnits > models.TryAtHomeMaxPerTicket {
		return nil, totalUnits, fmt.Errorf("Each Try-on ticket allows up to %d kurtis total (you selected %d).", models.TryAtHomeMaxPerTicket, totalUnits)
	}

	cache := map[string]struct {
		name, sku, imageURL, color string
		pricePaise                 int64
		stock                      int
		isPreorder                 bool
		sizesStock                 map[string]int
	}{}
	for k, qty := range needed {
		prod, ok := cache[k.productID]
		if !ok {
			var rawSizes string
			var price float64
			err := r.db.QueryRowContext(ctx, `
				SELECT COALESCE(name, ''), COALESCE(sku, ''), COALESCE(image_url, ''),
				       COALESCE(color, ''), COALESCE(price, 0), COALESCE(stock, 0),
				       COALESCE(is_preorder, FALSE), COALESCE(sizes_stock, '{}')
				FROM products WHERE id = $1
			`, k.productID).Scan(&prod.name, &prod.sku, &prod.imageURL, &prod.color, &price, &prod.stock, &prod.isPreorder, &rawSizes)
			if errors.Is(err, sql.ErrNoRows) {
				return nil, totalUnits, fmt.Errorf("Product %s is no longer available.", k.productID)
			}
			if err != nil {
				return nil, totalUnits, err
			}
			prod.pricePaise = int64(math.Round(price * 100))
			prod.sizesStock = map[string]int{}
			_ = json.Unmarshal([]byte(rawSizes), &prod.sizesStock)
			cache[k.productID] = prod
		}
		if prod.isPreorder {
			return nil, totalUnits, fmt.Errorf("%s is a preorder item and is not eligible for Try at Home.", prod.name)
		}
		if prod.stock < qty {
			return nil, totalUnits, fmt.Errorf("%s does not have enough stock (%d available).", prod.name, prod.stock)
		}
		if len(prod.sizesStock) > 0 {
			if k.size == "" {
				return nil, totalUnits, fmt.Errorf("Please select a size for %s.", prod.name)
			}
			avail, ok := prod.sizesStock[k.size]
			if !ok || avail < qty {
				return nil, totalUnits, fmt.Errorf("%s (size %s) does not have enough stock (%d available).", prod.name, k.size, avail)
			}
		}
	}

	resolved := make([]models.TryAtHomeCatalogItem, 0, len(expandedKeys))
	for _, k := range expandedKeys {
		prod := cache[k.productID]
		colour := strings.ToLower(strings.TrimSpace(prod.color))
		if colour == "" {
			colour = "standard"
		}
		resolved = append(resolved, models.TryAtHomeCatalogItem{
			TryAtHomeVariant: models.TryAtHomeVariant{
				ProductID: k.productID,
				Colour:    colour,
				Size:      k.size,
			},
			Name:       prod.name,
			SKU:        prod.sku,
			ImageURL:   prod.imageURL,
			Path:       "/product/" + url.PathEscape(k.productID),
			PricePaise: prod.pricePaise,
			Available:  prod.stock,
			Enabled:    true,
		})
	}
	return resolved, totalUnits, nil
}

// BookStandalone atomically consumes the soonest-to-expire valid ticket (FIFO)
// and creates a standalone Try at Home booking without deducting storefront stock.
func (r *TryAtHomeRepository) BookStandalone(
	ctx context.Context,
	uid, email string,
	addr models.TryAtHomeAddressInput,
	items []models.TryAtHomeCatalogItem,
) (models.TryAtHomeRequestView, error) {
	var view models.TryAtHomeRequestView
	if len(items) < 1 || len(items) > models.TryAtHomeMaxPerTicket {
		return view, fmt.Errorf("Select 1 to %d kurtis for Try at Home.", models.TryAtHomeMaxPerTicket)
	}
	_ = r.EnsureStarterTicket(ctx, uid)

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return view, err
	}
	defer tx.Rollback()

	// Lock and pick the soonest-to-expire valid ticket (FIFO).
	var ticketID int64
	err = tx.QueryRowContext(ctx, `
		SELECT id FROM try_on_tickets
		WHERE user_id = $1 AND status = 'available' AND expires_at > NOW()
		ORDER BY expires_at ASC, id ASC
		LIMIT 1 FOR UPDATE
	`, uid).Scan(&ticketID)
	if errors.Is(err, sql.ErrNoRows) {
		return view, ErrTryOnNoTickets
	}
	if err != nil {
		return view, err
	}

	// Re-verify live stock inside the transaction (without deducting stock —
	// stock confirmation happens only when the customer confirms/pays at Checkout).
	needed := map[string]int{}
	for _, it := range items {
		k := it.ProductID + "\x00" + it.Size
		needed[k]++
	}
	for k, qty := range needed {
		parts := strings.SplitN(k, "\x00", 2)
		pid, sz := parts[0], parts[1]
		var name, rawSizes string
		var stock int
		var preorder bool
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(name, ''), COALESCE(stock, 0), COALESCE(is_preorder, FALSE), COALESCE(sizes_stock, '{}')
			FROM products WHERE id = $1
		`, pid).Scan(&name, &stock, &preorder, &rawSizes); err != nil {
			return view, fmt.Errorf("Product %s is unavailable.", pid)
		}
		if preorder || stock < qty {
			return view, fmt.Errorf("%s is currently unavailable for Try at Home.", name)
		}
		sizes := map[string]int{}
		_ = json.Unmarshal([]byte(rawSizes), &sizes)
		if len(sizes) > 0 {
			if avail, ok := sizes[sz]; !ok || avail < qty {
				return view, fmt.Errorf("%s (size %s) does not have enough stock.", name, sz)
			}
		}
	}

	checkoutID := newTryAtHomeID("tah_")
	now := time.Now().UTC()
	addrLine := strings.TrimSpace(addr.AddressLine)
	if addrLine == "" && addr.Latitude != nil && addr.Longitude != nil {
		addrLine = fmt.Sprintf("Pinned GPS Location (%.5f, %.5f)", *addr.Latitude, *addr.Longitude)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO try_at_home_checkouts (
			id, uid, draft, submitted_at, request_type, status, ticket_id, ticket_refunded,
			customer_email, shipping_name, shipping_phone, shipping_address, shipping_city, shipping_state, shipping_zip_code,
			shipping_lat, shipping_lng
		) VALUES ($1, $2, '{}'::jsonb, $3, 'STANDALONE', 'BOOKED', $4, FALSE, $5, $6, $7, $8, $9, $10, $11, $12, $13)
	`, checkoutID, uid, now, ticketID,
		strings.TrimSpace(email),
		strings.TrimSpace(addr.FullName),
		strings.TrimSpace(addr.Phone),
		addrLine,
		strings.TrimSpace(addr.City),
		strings.TrimSpace(addr.State),
		strings.TrimSpace(addr.ZIPCode),
		addr.Latitude,
		addr.Longitude,
	); err != nil {
		return view, err
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE try_on_tickets
		SET status = 'used', checkout_id = $2, used_at = $3
		WHERE id = $1 AND status = 'available'
	`, ticketID, checkoutID, now); err != nil {
		return view, err
	}

	view = models.TryAtHomeRequestView{
		ID:              checkoutID,
		RequestType:     models.TryAtHomeRequestStandalone,
		Status:          "BOOKED",
		CustomerEmail:   email,
		ShippingName:    addr.FullName,
		ShippingPhone:   addr.Phone,
		ShippingAddress: addrLine,
		ShippingCity:    addr.City,
		ShippingState:   addr.State,
		ShippingZIPCode: addr.ZIPCode,
		ShippingLat:     addr.Latitude,
		ShippingLng:     addr.Longitude,
		TicketID:        &ticketID,
		SubmittedAt:     &now,
		CanCancel:       true,
		Items:           make([]models.TryAtHomeItem, 0, len(items)),
	}

	for idx, it := range items {
		var itemID int64
		pricePaise := it.PricePaise
		if pricePaise < 100 {
			pricePaise = 100
		}
		err := tx.QueryRowContext(ctx, `
			INSERT INTO try_at_home_items (
				checkout_id, slot, product_id, colour, size, main_product_id, main_size,
				name, sku, image_url, product_path, price_paise, status
			) VALUES ($1, $2, $3, $4, $5, '', '', $6, $7, $8, $9, $10, 'RESERVED')
			RETURNING id
		`, checkoutID, idx+1, it.ProductID, it.Colour, it.Size, it.Name, it.SKU, it.ImageURL, it.Path, pricePaise).Scan(&itemID)
		if err != nil {
			return view, err
		}
		if err := tryAtHomeAudit(ctx, tx, checkoutID, itemID, uid, "standalone_booked", map[string]any{
			"ticketId": ticketID,
			"slot":     idx + 1,
		}); err != nil {
			return view, err
		}
		view.Items = append(view.Items, models.TryAtHomeItem{
			TryAtHomeCatalogItem: it,
			ID:                   itemID,
			CheckoutID:           checkoutID,
			RequestType:          models.TryAtHomeRequestStandalone,
			CheckoutStatus:       "BOOKED",
			Status:               "RESERVED",
			CreatedAt:            now,
		})
	}

	if err := tx.Commit(); err != nil {
		return view, err
	}
	return view, nil
}

func releaseStandaloneTicket(ctx context.Context, tx *sql.Tx, checkoutID, actor string) (bool, error) {
	var ticketID sql.NullInt64
	var alreadyRefunded bool
	err := tx.QueryRowContext(ctx, `
		SELECT ticket_id, COALESCE(ticket_refunded, FALSE)
		FROM try_at_home_checkouts
		WHERE id = $1 AND request_type = 'STANDALONE'
		FOR UPDATE
	`, checkoutID).Scan(&ticketID, &alreadyRefunded)
	if errors.Is(err, sql.ErrNoRows) || !ticketID.Valid || alreadyRefunded {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var restored bool
	err = tx.QueryRowContext(ctx, `
		UPDATE try_on_tickets
		SET status = CASE WHEN expires_at > NOW() THEN 'available' ELSE 'expired' END,
		    checkout_id = NULL,
		    used_at = NULL
		WHERE id = $1 AND checkout_id = $2
		RETURNING (status = 'available')
	`, ticketID.Int64, checkoutID).Scan(&restored)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE try_at_home_checkouts SET ticket_refunded = $2 WHERE id = $1
	`, checkoutID, restored); err != nil {
		return false, err
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, 0, actor, "ticket_released", map[string]any{"ticketId": ticketID.Int64, "restored": restored}); err != nil {
		return false, err
	}
	return restored, nil
}

func (r *TryAtHomeRepository) CancelStandalone(ctx context.Context, uid, checkoutID, actor string) (bool, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()

	var owner, status, reqType string
	err = tx.QueryRowContext(ctx, `
		SELECT uid, COALESCE(status, 'BOOKED'), COALESCE(request_type, 'STANDALONE')
		FROM try_at_home_checkouts WHERE id = $1 FOR UPDATE
	`, checkoutID).Scan(&owner, &status, &reqType)
	if err != nil {
		return false, err
	}
	if uid != "" && owner != uid {
		return false, sql.ErrNoRows
	}
	if reqType != models.TryAtHomeRequestStandalone {
		return false, fmt.Errorf("%w Only standalone Try at Home requests can be cancelled here.", ErrTryAtHomeConflict)
	}
	if status != "BOOKED" && status != "PREPARED" {
		return false, fmt.Errorf("%w This Try at Home request can only be cancelled before dispatch.", ErrTryAtHomeConflict)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE try_at_home_items SET status = 'CANCELLED'
		WHERE checkout_id = $1 AND status IN ('RESERVED', 'PREPARED')
	`, checkoutID); err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE try_at_home_checkouts SET status = 'CANCELLED' WHERE id = $1
	`, checkoutID); err != nil {
		return false, err
	}
	refunded, err := releaseStandaloneTicket(ctx, tx, checkoutID, actor)
	if err != nil {
		return false, err
	}
	if err := tryAtHomeAudit(ctx, tx, checkoutID, 0, actor, "cancelled_before_dispatch", map[string]any{"ticketRefunded": refunded}); err != nil {
		return false, err
	}
	return refunded, tx.Commit()
}

func (r *TryAtHomeRepository) ListRequests(ctx context.Context, uid string) ([]models.TryAtHomeRequestView, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT t.id, COALESCE(t.request_type, 'ORDER_ADDON'), COALESCE(t.status, 'BOOKED'),
		       COALESCE(t.order_id, ''), COALESCE(t.customer_email, ''),
		       COALESCE(t.shipping_name, ''), COALESCE(t.shipping_phone, ''),
		       COALESCE(t.shipping_address, ''), COALESCE(t.shipping_city, ''),
		       COALESCE(t.shipping_state, ''), COALESCE(t.shipping_zip_code, ''),
		       t.shipping_lat, t.shipping_lng,
		       t.ticket_id, COALESCE(t.ticket_refunded, FALSE), t.submitted_at
		FROM try_at_home_checkouts t
		WHERE t.uid = $1 AND t.status <> 'DRAFT' AND t.submitted_at IS NOT NULL
		ORDER BY t.submitted_at DESC, t.id DESC
		LIMIT 100
	`, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	requests := []models.TryAtHomeRequestView{}
	byID := map[string]int{}
	for rows.Next() {
		var req models.TryAtHomeRequestView
		var ticketID sql.NullInt64
		var lat, lng sql.NullFloat64
		if err := rows.Scan(
			&req.ID, &req.RequestType, &req.Status, &req.OrderID, &req.CustomerEmail,
			&req.ShippingName, &req.ShippingPhone, &req.ShippingAddress, &req.ShippingCity,
			&req.ShippingState, &req.ShippingZIPCode, &lat, &lng, &ticketID, &req.TicketRefunded, &req.SubmittedAt,
		); err != nil {
			return nil, err
		}
		if lat.Valid && lng.Valid {
			lv, gv := lat.Float64, lng.Float64
			req.ShippingLat = &lv
			req.ShippingLng = &gv
		}
		if ticketID.Valid {
			id := ticketID.Int64
			req.TicketID = &id
		}
		req.Items = []models.TryAtHomeItem{}
		req.CanCancel = req.RequestType == models.TryAtHomeRequestStandalone && (req.Status == "BOOKED" || req.Status == "PREPARED")
		byID[req.ID] = len(requests)
		requests = append(requests, req)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(requests) == 0 {
		return requests, nil
	}

	items, err := r.Items(ctx, uid, "", 0)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	for _, it := range items {
		idx, ok := byID[it.CheckoutID]
		if !ok {
			continue
		}
		if it.Status == "DELIVERED_FOR_TRY_ON" && (it.ExpiresAt == nil || it.ExpiresAt.After(now)) {
			it.CanBuy = true
			requests[idx].CanConfirm = true
		}
		if it.ExpiresAt != nil && (requests[idx].ExpiresAt == nil || it.ExpiresAt.Before(*requests[idx].ExpiresAt)) {
			exp := *it.ExpiresAt
			requests[idx].ExpiresAt = &exp
		}
		requests[idx].Items = append(requests[idx].Items, it)
	}
	return requests, nil
}

func (r *TryAtHomeRepository) ConfirmPreview(ctx context.Context, uid string, itemIDs []int64, sale models.Sale) (models.TryAtHomeConfirmPreview, error) {
	preview := models.TryAtHomeConfirmPreview{Items: []models.TryAtHomeConfirmItem{}}
	if len(itemIDs) == 0 {
		return preview, errors.New("Select at least one tried kurti to confirm.")
	}
	seen := map[int64]bool{}
	cleanIDs := make([]int64, 0, len(itemIDs))
	for _, id := range itemIDs {
		if id > 0 && !seen[id] {
			seen[id] = true
			cleanIDs = append(cleanIDs, id)
		}
	}
	if len(cleanIDs) == 0 {
		return preview, errors.New("Select at least one valid Try at Home item.")
	}

	now := time.Now()
	for idx, id := range cleanIDs {
		var ci models.TryAtHomeConfirmItem
		var status, rawSizes, shipName, shipPhone, shipAddr, shipCity, shipState, shipZip string
		var stock int
		var livePrice float64
		var isPreorder bool
		var handedOverAt sql.NullTime
		var cat string
		err := r.db.QueryRowContext(ctx, `
			SELECT i.id, i.checkout_id, i.product_id, i.name, i.sku, i.colour, i.size,
			       i.image_url, i.product_path, i.status, i.handed_over_at,
			       COALESCE(p.price, i.price_paise / 100.0), COALESCE(p.stock, 0),
			       COALESCE(p.sizes_stock, '{}'), COALESCE(p.is_preorder, FALSE),
			       COALESCE(p.category, ''),
			       COALESCE(t.shipping_name, ''), COALESCE(t.shipping_phone, ''),
			       COALESCE(t.shipping_address, ''), COALESCE(t.shipping_city, ''),
			       COALESCE(t.shipping_state, ''), COALESCE(t.shipping_zip_code, '')
			FROM try_at_home_items i
			JOIN try_at_home_checkouts t ON t.id = i.checkout_id
			LEFT JOIN products p ON p.id = i.product_id
			WHERE i.id = $1 AND t.uid = $2
		`, id, uid).Scan(
			&ci.ItemID, &ci.CheckoutID, &ci.ProductID, &ci.Name, &ci.SKU, &ci.Colour, &ci.Size,
			&ci.ImageURL, &ci.Path, &status, &handedOverAt,
			&livePrice, &stock, &rawSizes, &isPreorder, &cat,
			&shipName, &shipPhone, &shipAddr, &shipCity, &shipState, &shipZip,
		)
		if errors.Is(err, sql.ErrNoRows) {
			return preview, fmt.Errorf("Try at Home item #%d was not found in your account.", id)
		}
		if err != nil {
			return preview, err
		}
		if status != "DELIVERED_FOR_TRY_ON" {
			return preview, fmt.Errorf("%s is not currently available to confirm (%s).", ci.Name, status)
		}
		if handedOverAt.Valid {
			exp := handedOverAt.Time.Add(models.TryAtHomeWindow)
			if !exp.After(now) {
				return preview, fmt.Errorf("The 48-hour try-on window for %s has ended.", ci.Name)
			}
			ci.ExpiresAt = &exp
		}
		effectivePrice := livePrice
		if sale.Active(now) {
			p := models.Product{ID: ci.ProductID, Price: livePrice, Category: cat, IsPreorder: isPreorder}
			savings := float64(sale.UnitSavings(p)) / 100
			if savings > 0 {
				ci.OriginalPrice = livePrice
				effectivePrice = math.Round((livePrice-savings)*100) / 100
			}
		}
		ci.Price = effectivePrice
		availQty := stock
		sizes := map[string]int{}
		_ = json.Unmarshal([]byte(rawSizes), &sizes)
		if len(sizes) > 0 {
			availQty = sizes[ci.Size]
		}
		ci.AvailableQty = availQty
		ci.InStock = availQty >= 1 && !isPreorder
		preview.Subtotal += effectivePrice
		preview.Items = append(preview.Items, ci)
		if idx == 0 {
			preview.ShippingName = shipName
			preview.ShippingPhone = shipPhone
			preview.ShippingAddress = shipAddr
			preview.ShippingCity = shipCity
			preview.ShippingState = shipState
			preview.ShippingZIPCode = shipZip
		}
	}
	preview.Subtotal = math.Round(preview.Subtotal*100) / 100
	return preview, nil
}

// ClaimTryAtHomeItemsForOrder runs inside CreateOrderWithTransaction after normal stock deduction.
// It validates ownership, DELIVERED_FOR_TRY_ON status, 48h window, and moves selected items to PURCHASE_PENDING.
func claimTryAtHomeItemsForOrder(ctx context.Context, tx *sql.Tx, uid, orderID string, itemIDs []int64) error {
	if len(itemIDs) == 0 {
		return nil
	}
	for _, id := range itemIDs {
		var owner, status, name string
		var handedOverAt sql.NullTime
		err := tx.QueryRowContext(ctx, `
			SELECT t.uid, i.status, i.name, i.handed_over_at
			FROM try_at_home_items i
			JOIN try_at_home_checkouts t ON t.id = i.checkout_id
			WHERE i.id = $1 FOR UPDATE OF i
		`, id).Scan(&owner, &status, &name, &handedOverAt)
		if err != nil {
			return fmt.Errorf("Try at Home item #%d not found: %w", id, err)
		}
		if uid != "" && owner != uid {
			return fmt.Errorf("Try at Home item #%d does not belong to this account", id)
		}
		if status != "DELIVERED_FOR_TRY_ON" {
			return fmt.Errorf("%s is no longer available to purchase (%s)", name, status)
		}
		if handedOverAt.Valid && !handedOverAt.Time.Add(models.TryAtHomeWindow).After(time.Now()) {
			return fmt.Errorf("the 48-hour try-on window for %s has ended", name)
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE try_at_home_items
			SET status = 'PURCHASE_PENDING', pending_order_id = $2
			WHERE id = $1
		`, id, orderID); err != nil {
			return err
		}
	}
	return nil
}

func finalizeTryAtHomeOrderSale(ctx context.Context, tx *sql.Tx, orderID string) error {
	rows, err := tx.QueryContext(ctx, `
		UPDATE try_at_home_items
		SET status = 'CONVERTED_TO_PURCHASE', sale_order_id = $1, pending_order_id = NULL
		WHERE pending_order_id = $1 AND status = 'PURCHASE_PENDING'
		RETURNING id, checkout_id
	`, orderID)
	if err != nil {
		return err
	}
	type itemRef struct {
		id         int64
		checkoutID string
	}
	var refs []itemRef
	checkoutSet := map[string]bool{}
	for rows.Next() {
		var ref itemRef
		if err := rows.Scan(&ref.id, &ref.checkoutID); err != nil {
			rows.Close()
			return err
		}
		refs = append(refs, ref)
		checkoutSet[ref.checkoutID] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if len(refs) == 0 {
		return nil
	}
	// Mark order as delivered immediately since the customer already holds the kurtis.
	if _, err := tx.ExecContext(ctx, `UPDATE orders SET status = 'delivered' WHERE id = $1`, orderID); err != nil {
		return err
	}
	for _, ref := range refs {
		if err := tryAtHomeAudit(ctx, tx, ref.checkoutID, ref.id, "system", "confirmed_via_checkout", map[string]string{"orderId": orderID}); err != nil {
			return err
		}
	}
	for cid := range checkoutSet {
		if _, err := tx.ExecContext(ctx, `
			UPDATE try_at_home_checkouts
			SET status = 'COMPLETED'
			WHERE id = $1 AND request_type = 'STANDALONE'
			  AND NOT EXISTS (
				SELECT 1 FROM try_at_home_items
				WHERE checkout_id = $1 AND status IN ('RESERVED', 'PREPARED', 'DISPATCHED', 'DELIVERED_FOR_TRY_ON', 'PURCHASE_PENDING')
			  )
		`, cid); err != nil {
			return err
		}
	}
	return nil
}

func releaseTryAtHomePendingItems(ctx context.Context, tx *sql.Tx, orderID string) error {
	_, err := tx.ExecContext(ctx, `
		UPDATE try_at_home_items
		SET status = CASE
			WHEN handed_over_at IS NOT NULL AND handed_over_at <= NOW() - INTERVAL '48 hours' THEN 'EXPIRED'
			ELSE 'DELIVERED_FOR_TRY_ON'
		END,
		pending_order_id = NULL
		WHERE pending_order_id = $1 AND status = 'PURCHASE_PENDING'
	`, orderID)
	return err
}

func (r *TryAtHomeRepository) DueTicketExpiryReminders(ctx context.Context) ([]TryOnTicketReminder, error) {
	rows, err := r.db.QueryContext(ctx, `
		WITH due AS (
			SELECT tk.id, tk.user_id, COALESCE(p.email, '') AS email, COALESCE(p.full_name, '') AS full_name, tk.expires_at
			FROM try_on_tickets tk
			LEFT JOIN profiles p ON p.user_id = tk.user_id
			WHERE tk.status = 'available'
			  AND tk.expires_at > NOW()
			  AND tk.expires_at <= NOW() + INTERVAL '3 days'
			  AND tk.expiry_reminder_sent_at IS NULL
			  AND COALESCE(p.email, '') <> ''
			ORDER BY tk.expires_at ASC
			LIMIT 20
		)
		UPDATE try_on_tickets t
		SET expiry_reminder_sent_at = NOW()
		FROM due
		WHERE t.id = due.id
		RETURNING due.id, due.user_id, due.email, due.full_name, due.expires_at
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []TryOnTicketReminder
	for rows.Next() {
		var rem TryOnTicketReminder
		if err := rows.Scan(&rem.TicketID, &rem.UserID, &rem.Email, &rem.FullName, &rem.ExpiresAt); err != nil {
			return nil, err
		}
		list = append(list, rem)
	}
	return list, rows.Err()
}

func (r *TryAtHomeRepository) ResetTicketExpiryReminder(ctx context.Context, ticketID int64) error {
	_, err := r.db.ExecContext(ctx, `UPDATE try_on_tickets SET expiry_reminder_sent_at = NULL WHERE id = $1`, ticketID)
	return err
}

func (r *TryAtHomeRepository) ResetItem24hReminder(ctx context.Context, itemIDs []int64) error {
	for _, id := range itemIDs {
		if _, err := r.db.ExecContext(ctx, `UPDATE try_at_home_items SET reminder_24h_sent_at = NULL WHERE id = $1`, id); err != nil {
			return err
		}
	}
	return nil
}

func (r *TryAtHomeRepository) DueItem24hReminders(ctx context.Context) ([]TryAtHomeItemReminder, error) {
	rows, err := r.db.QueryContext(ctx, `
		WITH due AS (
			SELECT i.id, i.checkout_id, t.uid,
			       COALESCE(NULLIF(t.customer_email, ''), p.email, '') AS email,
			       COALESCE(NULLIF(t.shipping_name, ''), p.full_name, '') AS full_name,
			       i.name, i.colour, i.size, i.image_url, i.price_paise,
			       i.handed_over_at + INTERVAL '48 hours' AS expires_at
			FROM try_at_home_items i
			JOIN try_at_home_checkouts t ON t.id = i.checkout_id
			LEFT JOIN profiles p ON p.user_id = t.uid
			WHERE i.status = 'DELIVERED_FOR_TRY_ON'
			  AND i.handed_over_at IS NOT NULL
			  AND i.handed_over_at <= NOW() - INTERVAL '24 hours'
			  AND i.handed_over_at > NOW() - INTERVAL '48 hours'
			  AND i.reminder_24h_sent_at IS NULL
			LIMIT 50
		)
		UPDATE try_at_home_items i
		SET reminder_24h_sent_at = NOW()
		FROM due
		WHERE i.id = due.id
		RETURNING due.checkout_id, due.uid, due.email, due.full_name, due.id, due.name, due.colour, due.size, due.image_url, due.price_paise, due.expires_at
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	grouped := map[string]*TryAtHomeItemReminder{}
	var order []string
	for rows.Next() {
		var checkoutID, uid, email, fullName, name, colour, size, imageURL string
		var itemID, pricePaise int64
		var exp time.Time
		if err := rows.Scan(&checkoutID, &uid, &email, &fullName, &itemID, &name, &colour, &size, &imageURL, &pricePaise, &exp); err != nil {
			return nil, err
		}
		if email == "" {
			continue
		}
		g, ok := grouped[checkoutID]
		if !ok {
			g = &TryAtHomeItemReminder{
				CheckoutID: checkoutID,
				UserID:     uid,
				Email:      email,
				FullName:   fullName,
				ExpiresAt:  exp,
			}
			grouped[checkoutID] = g
			order = append(order, checkoutID)
		}
		if exp.Before(g.ExpiresAt) {
			g.ExpiresAt = exp
		}
		g.ItemIDs = append(g.ItemIDs, itemID)
		g.Items = append(g.Items, models.TryAtHomeItem{
			ID: itemID,
			TryAtHomeCatalogItem: models.TryAtHomeCatalogItem{
				Name:       name,
				ImageURL:   imageURL,
				PricePaise: pricePaise,
				TryAtHomeVariant: models.TryAtHomeVariant{
					Colour: colour,
					Size:   size,
				},
			},
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]TryAtHomeItemReminder, 0, len(order))
	for _, id := range order {
		out = append(out, *grouped[id])
	}
	return out, nil
}

// RouteCandidates returns open standalone Try at Home deliveries (BOOKED, PREPARED, DISPATCHED)
// split into stops with valid GPS coordinates and booking IDs missing coordinates.
func (r *TryAtHomeRepository) RouteCandidates(ctx context.Context) ([]models.TryAtHomeRouteStop, []string, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT t.id, COALESCE(t.status, 'BOOKED'), COALESCE(t.shipping_name, ''), COALESCE(t.customer_email, ''),
		       COALESCE(t.shipping_phone, ''), COALESCE(t.shipping_address, ''), COALESCE(t.shipping_city, ''),
		       COALESCE(t.shipping_state, ''), COALESCE(t.shipping_zip_code, ''),
		       t.shipping_lat, t.shipping_lng,
		       i.product_id, i.name, i.sku, i.colour, i.size
		FROM try_at_home_checkouts t
		JOIN try_at_home_items i ON i.checkout_id = t.id
		WHERE t.request_type = 'STANDALONE'
		  AND t.status IN ('BOOKED', 'PREPARED', 'DISPATCHED')
		  AND i.status IN ('RESERVED', 'PREPARED', 'DISPATCHED')
		ORDER BY t.submitted_at ASC, t.id ASC, i.slot ASC
	`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	stopMap := map[string]*models.TryAtHomeRouteStop{}
	stopOrder := []string{}
	missingSet := map[string]bool{}
	missing := []string{}

	for rows.Next() {
		var cid, status, name, email, phone, addr, city, state, zip string
		var lat, lng sql.NullFloat64
		var pid, pname, sku, colour, size string
		if err := rows.Scan(&cid, &status, &name, &email, &phone, &addr, &city, &state, &zip, &lat, &lng, &pid, &pname, &sku, &colour, &size); err != nil {
			return nil, nil, err
		}
		if !lat.Valid || !lng.Valid {
			if !missingSet[cid] {
				missingSet[cid] = true
				missing = append(missing, cid)
			}
			continue
		}
		stop, ok := stopMap[cid]
		if !ok {
			parts := []string{}
			for _, p := range []string{addr, city, state, zip} {
				if strings.TrimSpace(p) != "" {
					parts = append(parts, strings.TrimSpace(p))
				}
			}
			stop = &models.TryAtHomeRouteStop{
				CheckoutID:    cid,
				Status:        status,
				CustomerName:  name,
				CustomerEmail: email,
				Phone:         phone,
				Address:       strings.Join(parts, ", "),
				Latitude:      lat.Float64,
				Longitude:     lng.Float64,
				Items:         []models.TryAtHomeBagItem{},
			}
			stopMap[cid] = stop
			stopOrder = append(stopOrder, cid)
		}
		merged := false
		for idx := range stop.Items {
			if stop.Items[idx].ProductID == pid && strings.EqualFold(stop.Items[idx].Colour, colour) && stop.Items[idx].Size == size {
				stop.Items[idx].Count++
				merged = true
				break
			}
		}
		if !merged {
			stop.Items = append(stop.Items, models.TryAtHomeBagItem{
				ProductID: pid,
				Name:      pname,
				SKU:       sku,
				Colour:    colour,
				Size:      size,
				Count:     1,
			})
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	stops := make([]models.TryAtHomeRouteStop, 0, len(stopOrder))
	for _, id := range stopOrder {
		stops = append(stops, *stopMap[id])
	}
	return stops, missing, nil
}

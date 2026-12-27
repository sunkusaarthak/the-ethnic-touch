package repository

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"

	"ethnictouch/internal/models"
)

var (
	ErrTryAtHomeConflict    = errors.New("Try at Home selections changed. Refresh checkout and try again.")
	ErrTryAtHomeUnavailable = errors.New("A selected Try at Home variant is unavailable.")
	ErrTryAtHomeDisabled    = errors.New("Try at Home is currently unavailable.")
)

type TryAtHomeRepository struct{ db *sql.DB }

func NewTryAtHomeRepository(db *sql.DB) *TryAtHomeRepository {
	return &TryAtHomeRepository{db: db}
}

func newTryAtHomeID(prefix string) string {
	var bytes [12]byte
	rand.Read(bytes[:])
	return prefix + hex.EncodeToString(bytes[:])
}

type tryAtHomeQueryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func (r *TryAtHomeRepository) Settings(ctx context.Context) (models.TryAtHomeSettings, error) {
	return tryAtHomeSettings(ctx, r.db, "")
}

func tryAtHomeSettings(ctx context.Context, db tryAtHomeQueryer, lock string) (models.TryAtHomeSettings, error) {
	var settings models.TryAtHomeSettings
	err := db.QueryRowContext(ctx, `SELECT enabled, max_items FROM try_at_home_settings WHERE singleton`+lock).
		Scan(&settings.Enabled, &settings.MaxItems)
	return settings, err
}

func (r *TryAtHomeRepository) UpdateSettings(ctx context.Context, actor string, settings models.TryAtHomeSettings) error {
	if settings.MaxItems < 1 || settings.MaxItems > models.TryAtHomePerOrder {
		return ErrTryAtHomeConflict
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `UPDATE try_at_home_settings SET enabled = $1, max_items = $2 WHERE singleton`,
		settings.Enabled, settings.MaxItems); err != nil {
		return err
	}
	if err := tryAtHomeAudit(ctx, tx, "", 0, actor, "settings_changed", settings); err != nil {
		return err
	}
	return tx.Commit()
}

const tryAtHomeCatalogColumns = `p.id, v.colour, v.size, COALESCE(p.name, ''), COALESCE(p.sku, ''),
	COALESCE(p.image_url, ''), COALESCE(ROUND(p.price * 100), 0)::bigint, v.available, v.enabled`

func scanTryAtHomeCatalog(scanner interface{ Scan(...any) error }) (models.TryAtHomeCatalogItem, error) {
	var item models.TryAtHomeCatalogItem
	err := scanner.Scan(&item.ProductID, &item.Colour, &item.Size, &item.Name, &item.SKU,
		&item.ImageURL, &item.PricePaise, &item.Available, &item.Enabled)
	return item, err
}

func (r *TryAtHomeRepository) Catalog(ctx context.Context, admin bool) ([]models.TryAtHomeCatalogItem, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT `+tryAtHomeCatalogColumns+`
		FROM try_at_home_variants v JOIN products p ON p.id = v.product_id
		WHERE $1 OR (v.enabled AND NOT COALESCE(p.is_preorder, FALSE) AND p.price >= 80
			AND LOWER(TRIM(p.color)) = v.colour)
		ORDER BY p.name, v.colour, v.size`, admin)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []models.TryAtHomeCatalogItem{}
	for rows.Next() {
		item, err := scanTryAtHomeCatalog(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (r *TryAtHomeRepository) Draft(ctx context.Context, uid, id string) (models.TryAtHomeDraft, error) {
	draft, err := readTryAtHomeDraft(ctx, r.db, uid, id, "")
	if id == "" && errors.Is(err, sql.ErrNoRows) {
		return models.TryAtHomeDraft{UID: uid, Items: []models.TryAtHomeDraftItem{}}, nil
	}
	return draft, err
}

func readTryAtHomeDraft(ctx context.Context, db tryAtHomeQueryer, uid, id, lock string) (models.TryAtHomeDraft, error) {
	var draft models.TryAtHomeDraft
	var payload []byte
	err := db.QueryRowContext(ctx, `SELECT id, version, COALESCE(order_id, ''), draft
		FROM try_at_home_checkouts t WHERE uid = $1
			AND (($2 = '' AND (order_id IS NULL OR EXISTS (
				SELECT 1 FROM orders o WHERE o.id = t.order_id AND o.status = 'pending'
			))) OR t.id = $2)
		ORDER BY (order_id IS NOT NULL) DESC, submitted_at DESC LIMIT 1`+lock, uid, id).
		Scan(&draft.ID, &draft.Version, &draft.OrderID, &payload)
	if err != nil {
		return draft, err
	}
	if err := json.Unmarshal(payload, &draft); err != nil {
		return draft, err
	}
	draft.UID = uid
	return draft, nil
}

func (r *TryAtHomeRepository) SaveDraft(ctx context.Context, draft models.TryAtHomeDraft) (models.TryAtHomeDraft, error) {
	payload, err := json.Marshal(struct {
		Terms string                      `json:"terms"`
		Items []models.TryAtHomeDraftItem `json:"items"`
	}{draft.Terms, draft.Items})
	if err != nil {
		return draft, err
	}
	if draft.ID == "" && draft.Version == 0 {
		draft.ID = newTryAtHomeID("tah_")
		err = r.db.QueryRowContext(ctx, `INSERT INTO try_at_home_checkouts (id, uid, draft)
			VALUES ($1, $2, $3) ON CONFLICT (uid) WHERE order_id IS NULL DO NOTHING RETURNING version`,
			draft.ID, draft.UID, payload).Scan(&draft.Version)
	} else {
		err = r.db.QueryRowContext(ctx, `UPDATE try_at_home_checkouts SET draft = $1, version = version + 1
			WHERE id = $2 AND uid = $3 AND version = $4 AND order_id IS NULL RETURNING version`,
			payload, draft.ID, draft.UID, draft.Version).Scan(&draft.Version)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return draft, ErrTryAtHomeConflict
	}
	return draft, err
}

// claimTryAtHomeOrder runs within regular order creation before taking stock locks.
// Each draft version can create exactly one regular order.
func claimTryAtHomeOrder(ctx context.Context, tx *sql.Tx, order *models.Order) (models.TryAtHomeDraft, error) {
	draft, err := readTryAtHomeDraft(ctx, tx, order.TryAtHome.UID, order.TryAtHome.ID, " FOR UPDATE")
	if err != nil {
		return draft, err
	}
	if draft.OrderID != "" || draft.Version != order.TryAtHome.Version || draft.Terms != models.TryAtHomeTerms || len(draft.Items) == 0 {
		return draft, ErrTryAtHomeConflict
	}
	settings, err := tryAtHomeSettings(ctx, tx, " FOR SHARE")
	if err != nil {
		return draft, err
	}
	if !settings.Enabled {
		return draft, ErrTryAtHomeDisabled
	}
	if len(draft.Items) > settings.MaxItems {
		return draft, ErrTryAtHomeConflict
	}

	lines := make([]models.TryAtHomeLine, 0, len(order.Items))
	for _, item := range order.Items {
		var eligible bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (
			SELECT 1 FROM try_at_home_variants v JOIN products p ON p.id = v.product_id
			WHERE v.product_id = $1 AND v.enabled AND LOWER(TRIM(p.color)) = v.colour
		)`, item.ProductID).Scan(&eligible); err != nil {
			return draft, err
		}
		if eligible && !item.IsPreorder {
			lines = append(lines, models.TryAtHomeLine{ProductID: item.ProductID, Size: item.Size})
		}
	}
	selections := make([]models.TryAtHomeSelection, len(draft.Items))
	for i, item := range draft.Items {
		selections[i] = item.TryAtHomeSelection
	}
	if err := models.ValidateTryAtHomeSelections(lines, selections); err != nil {
		return draft, err
	}
	return draft, nil
}

func reserveTryAtHomeItems(ctx context.Context, tx *sql.Tx, orderID string, draft models.TryAtHomeDraft) error {
	if _, err := tx.ExecContext(ctx, `UPDATE try_at_home_checkouts SET order_id = $1, submitted_at = NOW() WHERE id = $2`,
		orderID, draft.ID); err != nil {
		return err
	}
	sort.Slice(draft.Items, func(i, j int) bool {
		first, second := draft.Items[i].Variant, draft.Items[j].Variant
		if first.ProductID != second.ProductID {
			return first.ProductID < second.ProductID
		}
		if first.Colour != second.Colour {
			return first.Colour < second.Colour
		}
		return first.Size < second.Size
	})
	for slot, selection := range draft.Items {
		variant := selection.Variant
		var itemID int64
		err := tx.QueryRowContext(ctx, `WITH reserved(name, sku, image_url) AS (
			UPDATE try_at_home_variants v SET available = v.available - 1
			FROM products p WHERE v.product_id = $1 AND v.colour = $2 AND v.size = $3
			AND p.id = v.product_id AND LOWER(TRIM(p.color)) = v.colour
			AND NOT COALESCE(p.is_preorder, FALSE) AND v.enabled AND v.available > 0
			RETURNING COALESCE(p.name, ''), COALESCE(p.sku, ''), COALESCE(p.image_url, '')
		)
		INSERT INTO try_at_home_items (checkout_id, slot, product_id, colour, size, main_product_id, main_size,
			name, sku, image_url, product_path, price_paise, status)
		SELECT $4, $5, $1, $2, $3, $6, $7, reserved.name, reserved.sku, reserved.image_url, $8, $9, 'RESERVED'
		FROM reserved RETURNING id`,
			variant.ProductID, variant.Colour, variant.Size, draft.ID, slot+1,
			selection.MainLine.ProductID, selection.MainLine.Size, "/product/"+url.PathEscape(variant.ProductID), selection.PricePaise).
			Scan(&itemID)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrTryAtHomeUnavailable
		}
		if err != nil {
			return err
		}
		if err := tryAtHomeAudit(ctx, tx, draft.ID, itemID, draft.UID, "reserved", nil); err != nil {
			return err
		}
	}
	return nil
}

func tryAtHomeAudit(ctx context.Context, tx *sql.Tx, checkoutID string, itemID int64, actor, action string, details any) error {
	encoded := []byte("{}")
	if details != nil {
		var err error
		encoded, err = json.Marshal(details)
		if err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO try_at_home_audit (checkout_id, item_id, actor, action, details)
		VALUES (NULLIF($1, ''), NULLIF($2, 0), $3, $4, $5)`, checkoutID, itemID, actor, action, encoded)
	return err
}

func (r *TryAtHomeRepository) AttachOrderPayment(ctx context.Context, orderID, providerOrderID string) error {
	result, err := r.db.ExecContext(ctx, `UPDATE orders SET razorpay_order_id = $2 WHERE id = $1 AND status = 'pending'
		AND (COALESCE(razorpay_order_id, '') = '' OR razorpay_order_id = $2)`, orderID, providerOrderID)
	if err != nil {
		return err
	}
	if count, err := result.RowsAffected(); err != nil || count != 1 {
		return fmt.Errorf("%w: order payment is unavailable", ErrTryAtHomeConflict)
	}
	return nil
}

package repository

import (
	"context"
	"database/sql"
	"time"

	"github.com/lib/pq"
)

type ShoppingDrop struct {
	Slug       string         `json:"slug"`
	Title      string         `json:"title"`
	StartsAt   time.Time      `json:"startsAt"`
	EndsAt     time.Time      `json:"endsAt"`
	ProductIDs pq.StringArray `json:"productIds"`
	Published  bool           `json:"published"`
}

type ShoppingAlerts struct{ DB *sql.DB }

const dropColumns = "slug, title, starts_at, ends_at, product_ids, published"

func (s ShoppingAlerts) GetDrop(ctx context.Context, slug string) (ShoppingDrop, error) {
	var drop ShoppingDrop
	err := s.DB.QueryRowContext(ctx, "SELECT "+dropColumns+" FROM shopping_drops WHERE slug=$1 AND published", slug).
		Scan(&drop.Slug, &drop.Title, &drop.StartsAt, &drop.EndsAt, &drop.ProductIDs, &drop.Published)
	return drop, err
}

func (s ShoppingAlerts) SaveDrop(ctx context.Context, drop ShoppingDrop) error {
	result, err := s.DB.ExecContext(ctx, `INSERT INTO shopping_drops(slug,title,starts_at,ends_at,product_ids,published)
        SELECT $1,$2,$3,$4,$5,$6 WHERE (SELECT count(*) FROM products WHERE id=ANY($5))=cardinality($5) ON CONFLICT(slug) DO UPDATE SET title=excluded.title,
        starts_at=excluded.starts_at,ends_at=excluded.ends_at,product_ids=excluded.product_ids,published=excluded.published`,
		drop.Slug, drop.Title, drop.StartsAt, drop.EndsAt, drop.ProductIDs, drop.Published)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return sql.ErrNoRows
	}
	return err
}

func (s ShoppingAlerts) ListDrops(ctx context.Context, public bool) ([]ShoppingDrop, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT "+dropColumns+" FROM shopping_drops WHERE NOT $1 OR (published AND ends_at > now()) ORDER BY starts_at LIMIT 50", public)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	drops := []ShoppingDrop{}
	for rows.Next() {
		var drop ShoppingDrop
		if err := rows.Scan(&drop.Slug, &drop.Title, &drop.StartsAt, &drop.EndsAt, &drop.ProductIDs, &drop.Published); err != nil {
			return nil, err
		}
		drops = append(drops, drop)
	}
	return drops, rows.Err()
}

func (s ShoppingAlerts) Subscribe(ctx context.Context, id, uid, email, product, size, drop string) (bool, error) {
	result, err := s.DB.ExecContext(ctx, `INSERT INTO shopping_alerts(id,user_id,email,product_id,size,drop_slug)
        SELECT $1,$2,$3,NULLIF($4,''),$5,NULLIF($6,'')
        WHERE ($4 <> '' AND EXISTS (SELECT 1 FROM products p WHERE p.id=$4 AND NOT COALESCE(p.is_preorder,false)
            AND $5=ANY(string_to_array(p.sizes,','))
            AND CASE WHEN COALESCE(p.sizes_stock,'{}')::jsonb = '{}'::jsonb THEN COALESCE(p.stock,0)=0
                ELSE COALESCE((p.sizes_stock::jsonb ->> $5)::integer,0)=0 END))
        OR ($6 <> '' AND EXISTS (SELECT 1 FROM shopping_drops WHERE slug=$6 AND published AND starts_at>now()))
        ON CONFLICT DO NOTHING`, id, uid, email, product, size, drop)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	if err != nil || count == 1 {
		return count == 1, err
	}
	var existing bool
	err = s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM shopping_alerts WHERE user_id=$1
        AND COALESCE(product_id,'')=$2 AND size=$3 AND COALESCE(drop_slug,'')=$4 AND sent_at IS NULL AND failed_at IS NULL)`,
		uid, product, size, drop).Scan(&existing)
	return existing, err
}

func (s ShoppingAlerts) Cancel(ctx context.Context, uid, product, size, drop string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM shopping_alerts WHERE user_id=$1 AND COALESCE(product_id,'')=$2
        AND size=$3 AND COALESCE(drop_slug,'')=$4 AND sent_at IS NULL`, uid, product, size, drop)
	return err
}

type ShoppingAlertCount struct {
	ProductID string `json:"productId"`
	Size      string `json:"size"`
	Drop      string `json:"drop"`
	Waiting   int    `json:"waiting"`
	Failed    int    `json:"failed"`
}

func (s ShoppingAlerts) Counts(ctx context.Context) ([]ShoppingAlertCount, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT COALESCE(product_id,''), size, COALESCE(drop_slug,''),
        COUNT(*) FILTER (WHERE failed_at IS NULL), COUNT(*) FILTER (WHERE failed_at IS NOT NULL)
        FROM shopping_alerts WHERE sent_at IS NULL GROUP BY 1,2,3 ORDER BY 4 DESC,5 DESC,1,2 LIMIT 100`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := []ShoppingAlertCount{}
	for rows.Next() {
		var count ShoppingAlertCount
		if err := rows.Scan(&count.ProductID, &count.Size, &count.Drop, &count.Waiting, &count.Failed); err != nil {
			return nil, err
		}
		counts = append(counts, count)
	}
	return counts, rows.Err()
}

type ShoppingAlertJob struct {
	ID, Email, ProductID, Size, Drop string
	Attempts                         int
}

const restockAvailable = `p.stock>0 AND NOT COALESCE(p.is_preorder,false)
	AND a.size=ANY(string_to_array(p.sizes,','))
	AND (COALESCE(p.sizes_stock,'{}')::jsonb='{}'::jsonb
		OR (p.sizes_stock::jsonb ->> a.size)::integer > 0)`

func (s ShoppingAlerts) Claim(ctx context.Context) (ShoppingAlertJob, error) {
	var job ShoppingAlertJob
	// Start the wait when the worker sees this size return. Reset it if stock runs out
	// before the first send. An in-flight retry keeps its existing delivery window.
	if _, err := s.DB.ExecContext(ctx, `UPDATE shopping_alerts a
		SET restocked_at=CASE WHEN (`+restockAvailable+`) IS TRUE THEN now() END
		FROM products p WHERE p.id=a.product_id
		AND a.sent_at IS NULL AND a.failed_at IS NULL
		AND ((a.restocked_at IS NULL AND (`+restockAvailable+`) IS TRUE)
			OR (a.attempts=0 AND a.restocked_at IS NOT NULL AND (`+restockAvailable+`) IS NOT TRUE))`); err != nil {
		return job, err
	}
	// A finite retry window stays within the email provider's request-key retention window.
	if _, err := s.DB.ExecContext(ctx, `UPDATE shopping_alerts SET failed_at=now()
        WHERE sent_at IS NULL AND failed_at IS NULL AND retry_until<=now() AND available_at<=now()`); err != nil {
		return job, err
	}
	err := s.DB.QueryRowContext(ctx, `WITH next AS (
        SELECT a.id FROM shopping_alerts a LEFT JOIN products p ON p.id=a.product_id
        LEFT JOIN shopping_drops d ON d.slug=a.drop_slug
        WHERE a.sent_at IS NULL AND a.failed_at IS NULL AND a.available_at<=now()
          AND ((d.published AND d.starts_at + interval '5 hours' <= now() AND d.ends_at>now() AND EXISTS (
            SELECT 1 FROM products dp WHERE dp.id=ANY(d.product_ids) AND (dp.stock>0 OR dp.is_preorder))) OR
          (a.restocked_at + interval '5 hours' <= now() AND (`+restockAvailable+`)))
        ORDER BY a.available_at,a.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED)
        UPDATE shopping_alerts a SET available_at=now()+interval '2 minutes',attempts=a.attempts+1,
            retry_until=COALESCE(a.retry_until,now()+interval '6 hours')
        FROM next WHERE a.id=next.id RETURNING a.id,a.email,COALESCE(a.product_id,''),a.size,COALESCE(a.drop_slug,''),a.attempts`).
		Scan(&job.ID, &job.Email, &job.ProductID, &job.Size, &job.Drop, &job.Attempts)
	return job, err
}

func (s ShoppingAlerts) Finish(ctx context.Context, job ShoppingAlertJob, sent bool) error {
	// Drop the recipient email from completed rows.
	_, err := s.DB.ExecContext(ctx, `UPDATE shopping_alerts SET sent_at=CASE WHEN $3 THEN now() END,
        email=CASE WHEN $3 THEN '' ELSE email END,
        failed_at=CASE WHEN NOT $3 AND attempts>=5 THEN now() END,
        available_at=now()+interval '5 minutes'
        WHERE id=$1 AND attempts=$2 AND sent_at IS NULL AND failed_at IS NULL`, job.ID, job.Attempts, sent)
	return err
}

type CustomerShoppingAlert struct {
	ProductID string `json:"productId"`
	Size      string `json:"size"`
	Drop      string `json:"drop"`
	Label     string `json:"label"`
}

func (s ShoppingAlerts) ForCustomer(ctx context.Context, uid string) ([]CustomerShoppingAlert, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT COALESCE(a.product_id,''),a.size,COALESCE(a.drop_slug,''),COALESCE(p.name,d.title,'')
 FROM shopping_alerts a LEFT JOIN products p ON p.id=a.product_id LEFT JOIN shopping_drops d ON d.slug=a.drop_slug
 WHERE a.user_id=$1 AND a.sent_at IS NULL AND a.failed_at IS NULL ORDER BY a.created_at DESC LIMIT 100`, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	alerts := []CustomerShoppingAlert{}
	for rows.Next() {
		var alert CustomerShoppingAlert
		if err := rows.Scan(&alert.ProductID, &alert.Size, &alert.Drop, &alert.Label); err != nil {
			return nil, err
		}
		alerts = append(alerts, alert)
	}
	return alerts, rows.Err()
}

func (s ShoppingAlerts) WantsPromotionalEmail(ctx context.Context, uid, email string) (bool, error) {
	var optedIn bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM promotional_email_preferences
        WHERE user_id=$1 AND email=$2)`, uid, email).Scan(&optedIn)
	return optedIn, err
}

func (s ShoppingAlerts) SetPromotionalEmail(ctx context.Context, uid, email string, enabled bool) error {
	if !enabled {
		_, err := s.DB.ExecContext(ctx, "DELETE FROM promotional_email_preferences WHERE user_id=$1", uid)
		return err
	}
	_, err := s.DB.ExecContext(ctx, `INSERT INTO promotional_email_preferences(user_id,email) VALUES ($1,$2)
        ON CONFLICT(user_id) DO UPDATE SET email=excluded.email, consented_at=now()
        WHERE promotional_email_preferences.email <> excluded.email`, uid, email)
	return err
}

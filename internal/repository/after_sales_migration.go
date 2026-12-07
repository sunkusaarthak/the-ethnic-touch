package repository

import (
	"database/sql"
	"fmt"
	"os"
	"strings"
	"time"

	"ethnictouch/internal/models"
	"github.com/lib/pq"
)

// NULL identifies rows written before checkout began storing the policy.
func snapshotHistoricalPolicies(db *sql.DB) error {
	var effective time.Time
	if raw := strings.TrimSpace(os.Getenv("AFTER_SALES_POLICY_EFFECTIVE_AT")); raw != "" {
		date, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			return fmt.Errorf("invalid AFTER_SALES_POLICY_EFFECTIVE_AT: use RFC3339")
		}
		effective = date
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.Query("SELECT id, COALESCE(created_at,'') FROM orders WHERE after_sales_policy IS NULL FOR UPDATE")
	if err != nil {
		return err
	}
	defer rows.Close()
	var eligible []string
	for rows.Next() {
		var id, created string
		if err := rows.Scan(&id, &created); err != nil {
			return err
		}
		placed, err := time.Parse(time.RFC3339Nano, created)
		if err == nil && !effective.IsZero() && !placed.Before(effective) {
			eligible = append(eligible, id)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if len(eligible) > 0 {
		if _, err := tx.Exec("UPDATE orders SET after_sales_policy=$1 WHERE id=ANY($2) AND after_sales_policy IS NULL", models.AfterSalesPolicyVersion, pq.Array(eligible)); err != nil {
			return err
		}
	}
	if _, err := tx.Exec("UPDATE orders SET after_sales_policy='legacy' WHERE after_sales_policy IS NULL"); err != nil {
		return err
	}
	if _, err := tx.Exec("ALTER TABLE orders ALTER COLUMN after_sales_policy SET DEFAULT 'legacy', ALTER COLUMN after_sales_policy SET NOT NULL"); err != nil {
		return err
	}
	return tx.Commit()
}

package main

import (
	"context"
	"crypto/x509"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/joho/godotenv"
	"github.com/lib/pq"
)

type databaseConfig struct {
	host, port, name, dsn string
}

func loadDatabase(path string, allowSourceTLSWithoutCA bool) (databaseConfig, error) {
	values, err := godotenv.Read(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return databaseConfig{}, fmt.Errorf("connection file %q is missing", path)
		}
		return databaseConfig{}, fmt.Errorf("could not read connection file %q", path)
	}
	for _, name := range []string{"DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"} {
		if strings.TrimSpace(values[name]) == "" {
			return databaseConfig{}, fmt.Errorf("%s is required in %s", name, path)
		}
	}
	sslmode := strings.TrimSpace(values["DB_SSLMODE"])
	if sslmode == "" {
		sslmode = "verify-full"
	}
	if sslmode != "verify-full" && !(allowSourceTLSWithoutCA && sslmode == "require") {
		return databaseConfig{}, fmt.Errorf("%s must use DB_SSLMODE=verify-full", path)
	}
	host, port, name := values["DB_HOST"], values["DB_PORT"], values["DB_NAME"]
	uri := url.URL{Scheme: "postgres", Host: net.JoinHostPort(host, port), Path: "/" + name,
		User: url.UserPassword(values["DB_USER"], values["DB_PASSWORD"])}
	query := url.Values{"sslmode": {sslmode}, "connect_timeout": {"10"}}
	if sslmode == "verify-full" {
		ca, err := rootCertificate(path, values["PGSSLROOTCERT"])
		if err != nil {
			return databaseConfig{}, err
		}
		query.Set("sslrootcert", ca)
	}
	uri.RawQuery = query.Encode()
	return databaseConfig{host: host, port: port, name: name, dsn: uri.String()}, nil
}

func rootCertificate(path, value string) (string, error) {
	ca := strings.TrimSpace(value)
	switch ca {
	case "", "system":
		return "system", nil
	default:
		if !filepath.IsAbs(ca) {
			ca = filepath.Join(filepath.Dir(path), ca)
		}
		ca, err := filepath.Abs(ca)
		if err != nil {
			return "", fmt.Errorf("invalid CA certificate path in %s", path)
		}
		if info, err := os.Stat(ca); err != nil || !info.Mode().IsRegular() {
			return "", fmt.Errorf("CA certificate file for %s is unavailable", path)
		}
		return filepath.ToSlash(ca), nil
	}
}

func main() {
	sourceFile := flag.String("source-env", ".env.migration-source", "local file containing old PostgreSQL connection values")
	targetFile := flag.String("target-env", ".env", "local file containing staging PostgreSQL connection values")
	stagingHost := flag.String("staging-host", "", "exact staging database hostname, required for -apply")
	apply := flag.Bool("apply", false, "commit the import to staging")
	replace := flag.Bool("replace-conflicts", false, "replace matching staging rows with different values")
	catalogOnly := flag.Bool("catalog-only", false, "copy only products and product images")
	flag.Parse()
	tables := catalogTables
	if *catalogOnly {
		tables = tables[:2]
	}
	if err := run(*sourceFile, *targetFile, *stagingHost, *apply, *replace, tables); err != nil {
		fmt.Fprintln(os.Stderr, "Migration:", err)
		os.Exit(1)
	}
}

func run(sourceFile, targetFile, stagingHost string, apply, replace bool, tables []tableSpec) error {
	src, err := loadDatabase(sourceFile, true)
	if err != nil {
		return err
	}
	dst, err := loadDatabase(targetFile, false)
	if err != nil {
		return err
	}
	if strings.EqualFold(strings.TrimSuffix(src.host, "."), strings.TrimSuffix(dst.host, ".")) {
		return errors.New("source and staging must use different database hosts")
	}
	if (apply || stagingHost != "") && !strings.EqualFold(stagingHost, dst.host) {
		return errors.New("-staging-host must exactly match the destination DB_HOST")
	}

	source, err := sql.Open("postgres", src.dsn)
	if err != nil {
		return errors.New("invalid source connection configuration")
	}
	defer source.Close()
	target, err := sql.Open("postgres", dst.dsn)
	if err != nil {
		return errors.New("invalid staging connection configuration")
	}
	defer target.Close()
	fmt.Printf("Source: %s:%s/%s\nStaging: %s:%s/%s\n", src.host, src.port, src.name, dst.host, dst.port, dst.name)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	return migrate(ctx, source, target, apply, replace, tables, os.Stdout)
}

type tableSpec struct {
	name          string
	columns       []string
	match         string
	where         string
	expressions   map[string]string
	skipIfMissing bool
	skipUpdate    []string
}

var catalogTables = []tableSpec{
	{name: "products", columns: strings.Fields("id name description price image_url stock category sizes sizes_stock collection fabric color sleeve_type neck_type pattern occasion sku tags original_price is_new_arrival is_best_seller is_featured is_preorder created_at fit"), match: "t.id=s.id"},
	{name: "product_images", columns: strings.Fields("product_id image_url"), match: "t.product_id=s.product_id AND t.image_url=s.image_url"},
	{name: "gift_tiers", columns: strings.Fields("name threshold reward_type discount_type discount_value coupon_format physical_name coupon_expiry_days"), match: "t.name=s.name"},
	{name: "coupons", columns: strings.Fields("id code type value min_order expiry_date is_active usage_limit used_count"),
		match: "lower(trim(t.code))=lower(trim(s.code))",
		where: `COALESCE(trim(user_id),'')='' AND COALESCE(trim(owner_email),'')=''
            AND strpos(lower(id),'cp_gift_')<>1 AND strpos(lower(id),'cp_spin_')<>1
            AND upper(trim(code)) NOT LIKE 'SPIN-%' AND upper(trim(code)) NOT LIKE 'GFT-%'`,
		expressions: map[string]string{"used_count": "0"}, skipUpdate: []string{"id", "used_count"}},
	{name: "system_config", columns: []string{"key", "value"}, match: "t.key=s.key",
		where:       `key IN ('homepage_config','store_sale','checkout_config','preorder_pickup_config','spin_wheel_config')`,
		expressions: map[string]string{"value": `CASE WHEN key='homepage_config' THEN (value::jsonb - 'reviews')::text ELSE value::jsonb::text END`}},
	{name: "shopping_drops", columns: strings.Fields("slug title starts_at ends_at product_ids published"), match: "t.slug=s.slug",
		expressions: map[string]string{"published": "FALSE"}, skipIfMissing: true},
}

type plannedTable struct {
	spec                            tableSpec
	payload                         string
	columns                         []string
	update                          []string
	additions, conflicts, unchanged int
}

func publicColumns(ctx context.Context, tx *sql.Tx, name string) (map[string]bool, error) {
	rows, err := tx.QueryContext(ctx, `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`, name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var col string
		if err := rows.Scan(&col); err != nil {
			return nil, err
		}
		cols[col] = true
	}
	return cols, rows.Err()
}

func quoteColumns(columns []string, prefix string) string {
	quoted := make([]string, len(columns))
	for i, column := range columns {
		quoted[i] = prefix + pq.QuoteIdentifier(column)
	}
	return strings.Join(quoted, ", ")
}

func (p plannedTable) sourceRows() string {
	return "WITH source_rows AS (SELECT * FROM jsonb_populate_recordset(NULL::" + p.table() + ", $1::jsonb)) "
}

func (p plannedTable) table() string { return "public." + pq.QuoteIdentifier(p.spec.name) }

func (p plannedTable) differences() string {
	if p.spec.name == "system_config" {
		return "t.value::jsonb IS DISTINCT FROM s.value::jsonb"
	}
	if len(p.update) == 0 {
		return "FALSE"
	}
	return "ROW(" + quoteColumns(p.update, "t.") + ") IS DISTINCT FROM ROW(" + quoteColumns(p.update, "s.") + ")"
}

func prepare(ctx context.Context, source, target *sql.Tx, spec tableSpec) (plannedTable, error) {
	p := plannedTable{spec: spec}
	sourceCols, err := publicColumns(ctx, source, spec.name)
	if err != nil {
		return p, err
	}
	if len(sourceCols) == 0 && spec.skipIfMissing {
		return p, nil
	}
	if len(sourceCols) == 0 {
		return p, errors.New("required table is missing from source")
	}
	// Fail closed if the old coupon schema cannot distinguish private coupons.
	if spec.name == "coupons" && (!sourceCols["user_id"] || !sourceCols["owner_email"]) {
		return p, errors.New("source coupon ownership fields are missing")
	}
	targetCols, err := publicColumns(ctx, target, spec.name)
	if err != nil {
		return p, err
	}
	expressions := make([]string, 0, len(spec.columns))
	for _, col := range spec.columns {
		if !targetCols[col] {
			return p, fmt.Errorf("staging is missing column %s, start its backend to apply migrations", col)
		}
		if !sourceCols[col] && spec.expressions[col] == "" {
			if col == "fit" || col == "coupon_expiry_days" {
				continue
			}
			return p, fmt.Errorf("source is missing column %s", col)
		}
		p.columns = append(p.columns, col)
		expression := pq.QuoteIdentifier(col)
		if expr := spec.expressions[col]; expr != "" {
			expression = expr + " AS " + expression
		}
		expressions = append(expressions, expression)
		if !slices.Contains(spec.skipUpdate, col) {
			p.update = append(p.update, col)
		}
	}
	query := "SELECT COALESCE(jsonb_agg(to_jsonb(selected)), '[]'::jsonb) FROM (SELECT " + strings.Join(expressions, ", ") + " FROM " + p.table()
	if spec.where != "" {
		query += " WHERE " + spec.where
	}
	if spec.name == "product_images" {
		query += " GROUP BY product_id, image_url ORDER BY min(id)"
		p.update = nil
	}
	if err := source.QueryRowContext(ctx, query+") AS selected").Scan(&p.payload); err != nil {
		return p, err
	}

	// Detect ambiguous matching rows before any staging writes.
	matchCount := p.sourceRows() + "SELECT EXISTS(SELECT 1 FROM source_rows s WHERE (SELECT count(*) FROM " + p.table() + " t WHERE " + spec.match + ")>1)"
	var ambiguous bool
	if err := target.QueryRowContext(ctx, matchCount, p.payload).Scan(&ambiguous); err != nil {
		return p, err
	}
	if ambiguous && spec.name != "product_images" {
		return p, errors.New("multiple staging rows match a source record")
	}
	if spec.name == "coupons" || spec.name == "gift_tiers" {
		key := "lower(trim(code))"
		if spec.name == "gift_tiers" {
			key = "name"
		}
		if err := target.QueryRowContext(ctx, p.sourceRows()+"SELECT EXISTS(SELECT 1 FROM source_rows GROUP BY "+key+" HAVING count(*)>1)", p.payload).Scan(&ambiguous); err != nil {
			return p, err
		}
		if ambiguous {
			return p, errors.New("duplicate matching keys in source")
		}
	}
	if spec.name == "coupons" {
		unsafeMatch := p.sourceRows() + `SELECT EXISTS(SELECT 1 FROM source_rows s JOIN public.coupons t
			ON ` + spec.match + ` OR s.id=t.id
			WHERE COALESCE(trim(t.user_id),'')<>'' OR COALESCE(trim(t.owner_email),'')<>''
				OR (s.id=t.id AND lower(trim(s.code))<>lower(trim(t.code))))`
		if err := target.QueryRowContext(ctx, unsafeMatch, p.payload).Scan(&ambiguous); err != nil {
			return p, err
		}
		if ambiguous {
			return p, errors.New("a public coupon matches a private staging coupon or shares an ID with a different code")
		}
	}
	comparison := p.sourceRows() + `SELECT count(*) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM ` + p.table() + " t WHERE " + spec.match + `)),
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ` + p.table() + " t WHERE " + spec.match + " AND (" + p.differences() + `))),
        count(*) FROM source_rows s`
	var total int
	err = target.QueryRowContext(ctx, comparison, p.payload).Scan(&p.additions, &p.conflicts, &total)
	p.unchanged = total - p.additions - p.conflicts
	return p, err
}

func migrate(ctx context.Context, source, target *sql.DB, apply, replace bool, tables []tableSpec, w io.Writer) error {
	src, err := source.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return sanitized("open read-only source snapshot", err)
	}
	defer src.Rollback()
	dst, err := target.BeginTx(ctx, &sql.TxOptions{ReadOnly: !apply, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return sanitized("open staging transaction", err)
	}
	defer dst.Rollback()
	if apply {
		// Serialize with catalog editors and checkout stock deductions until commit.
		if _, err = dst.ExecContext(ctx, `SET LOCAL lock_timeout='5s'`); err != nil {
			return sanitized("set staging lock timeout", err)
		}
		lock := []string{}
		for _, table := range tables {
			lock = append(lock, "public."+pq.QuoteIdentifier(table.name))
		}
		if _, err = dst.ExecContext(ctx, "LOCK TABLE "+strings.Join(lock, ", ")+" IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return sanitized("lock staging tables", err)
		}
	}
	var plans []plannedTable
	var conflicts int
	for _, spec := range tables {
		plan, err := prepare(ctx, src, dst, spec)
		if err != nil {
			return sanitized("prepare "+spec.name, err)
		}
		if len(plan.columns) == 0 {
			fmt.Fprintf(w, "%s: absent in source, skipped\n", spec.name)
			continue
		}
		fmt.Fprintf(w, "%s: %d new, %d conflicting, %d unchanged\n", spec.name, plan.additions, plan.conflicts, plan.unchanged)
		conflicts += plan.conflicts
		plans = append(plans, plan)
	}
	if !apply {
		fmt.Fprintln(w, "Preview only. No staging rows written.")
		return nil
	}
	if conflicts > 0 && !replace {
		return errors.New("staging contains conflicting rows; preview them and add -replace-conflicts only if they should be replaced")
	}
	for _, plan := range plans {
		if err := plan.apply(ctx, dst); err != nil {
			return sanitized("write "+plan.spec.name, err)
		}
	}
	if err := dst.Commit(); err != nil {
		return sanitized("commit staging import", err)
	}
	fmt.Fprintln(w, "Staging import committed.")
	return nil
}

func (p plannedTable) apply(ctx context.Context, tx *sql.Tx) error {
	if p.conflicts > 0 {
		assignments := make([]string, len(p.update))
		for i, col := range p.update {
			quoted := pq.QuoteIdentifier(col)
			assignments[i] = quoted + "=s." + quoted
		}
		update := p.sourceRows() + "UPDATE " + p.table() + " t SET " + strings.Join(assignments, ", ") + " FROM source_rows s WHERE " + p.spec.match + " AND (" + p.differences() + ")"
		if _, err := tx.ExecContext(ctx, update, p.payload); err != nil {
			return err
		}
	}
	if p.additions == 0 {
		return nil
	}
	insert := p.sourceRows() + "INSERT INTO " + p.table() + " (" + quoteColumns(p.columns, "") + ") SELECT " + quoteColumns(p.columns, "s.") +
		" FROM source_rows s WHERE NOT EXISTS(SELECT 1 FROM " + p.table() + " t WHERE " + p.spec.match + ")"
	if p.spec.name == "product_images" {
		insert = `WITH source_rows AS (
			SELECT value->>'product_id' AS product_id, value->>'image_url' AS image_url, min(ordinality) AS position
			FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS item(value, ordinality) GROUP BY 1,2
		)
		INSERT INTO public.product_images (product_id,image_url)
		SELECT s.product_id,s.image_url FROM source_rows s WHERE NOT EXISTS (
			SELECT 1 FROM public.product_images t WHERE ` + p.spec.match + `)
		ORDER BY s.position`
	}
	_, err := tx.ExecContext(ctx, insert, p.payload)
	return err
}

func sanitized(action string, err error) error {
	var unknownCA x509.UnknownAuthorityError
	if errors.As(err, &unknownCA) {
		return fmt.Errorf("%s failed: certificate authority is not trusted; set PGSSLROOTCERT in that database's connection file", action)
	}
	var pg *pq.Error
	if errors.As(err, &pg) {
		message := strings.ToLower(pg.Message)
		if pg.Code == "28000" && (strings.Contains(message, "no encryption") || strings.Contains(message, "ssl off") || strings.Contains(message, "ssl is required")) {
			return fmt.Errorf("%s failed: the database rejected connections without TLS (PostgreSQL %s)", action, pg.Code)
		}
		return fmt.Errorf("%s failed (PostgreSQL %s)", action, pg.Code)
	}
	var network net.Error
	if errors.As(err, &network) {
		return fmt.Errorf("%s failed: database or network unavailable", action)
	}
	return fmt.Errorf("%s: %w", action, err)
}

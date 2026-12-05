package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ethnictouch/internal/config"
	"ethnictouch/internal/repository"
	"github.com/lib/pq"
)

func TestLoadDatabaseDefaultsToSystemTrust(t *testing.T) {
	path := filepath.Join(t.TempDir(), "database.env")
	settings := "DB_HOST=db.example.invalid\nDB_PORT=5432\nDB_NAME=catalog\nDB_USER=reader\nDB_PASSWORD=fixture\n"
	if err := os.WriteFile(path, []byte(settings), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadDatabase(path, true)
	if err != nil {
		t.Fatal(err)
	}
	uri, err := url.Parse(cfg.dsn)
	if err != nil {
		t.Fatal(err)
	}
	if uri.Query().Get("sslmode") != "verify-full" || uri.Query().Get("sslrootcert") != "system" {
		t.Fatal("expected hostname verification using the system trust store")
	}
	if err := os.WriteFile(path, []byte(settings+"PGSSLROOTCERT=missing.pem\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadDatabase(path, true); err == nil {
		t.Fatal("expected an explicit missing CA file to be rejected")
	}
	if err := os.WriteFile(path, []byte(settings+"DB_SSLMODE=require\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err = loadDatabase(path, true)
	if err != nil {
		t.Fatal(err)
	}
	uri, err = url.Parse(cfg.dsn)
	if err != nil || uri.Query().Get("sslmode") != "require" {
		t.Fatal("expected the source to allow encrypted connections without a CA")
	}
	if _, err := loadDatabase(path, false); err == nil {
		t.Fatal("expected staging to require hostname and certificate verification")
	}
}

func TestMigrateCatalogPostgres(t *testing.T) {
	raw := os.Getenv("TET_TEST_POSTGRES_URL")
	if raw == "" {
		t.Skip("set TET_TEST_POSTGRES_URL to a disposable PostgreSQL instance")
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	root, err := sql.Open("postgres", raw)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	user := u.User.Username()
	password, _ := u.User.Password()
	newFixture := func() *sql.DB {
		t.Helper()
		name := "migration_test_" + strings.ToLower(rand.Text())
		if _, err := root.Exec("CREATE DATABASE " + pq.QuoteIdentifier(name)); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := root.Exec("DROP DATABASE " + pq.QuoteIdentifier(name)); err != nil {
				t.Error(err)
			}
		})
		db, err := repository.InitDB(&config.Config{DBHost: u.Hostname(), DBPort: u.Port(),
			DBName: name, DBUser: user, DBPassword: password, DBSSLMode: u.Query().Get("sslmode")})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		return db
	}
	source, target := newFixture(), newFixture()
	exec := func(db *sql.DB, query string) {
		t.Helper()
		if _, err := db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	count := func(db *sql.DB, query string, want int) {
		t.Helper()
		var got int
		if err := db.QueryRow(query).Scan(&got); err != nil || got != want {
			t.Fatalf("expected %d, got %d: %v (%s)", want, got, err, query)
		}
	}
	exec(source, `INSERT INTO products(id,name,stock) VALUES ('catalog-new','Office Cotton',4);
        UPDATE products SET stock=19 WHERE id='1';
        INSERT INTO product_images(product_id,image_url) VALUES ('catalog-new','/front.jpg'),('catalog-new','/front.jpg');
        INSERT INTO coupons(id,code,user_id,owner_email,used_count) VALUES
            ('bound','TEST-PRIVATE','private-user','',3),('email','TEST-EMAIL','','private@example.invalid',0),
            ('cp_gift_order','REWARD-CUSTOM','','',0),('open','TEST-PUBLIC','','',7);
        INSERT INTO system_config(key,value) VALUES
            ('homepage_config','{"hero_slides":[],"reviews":[{"name":"source person"}]}'),
            ('auth_config','{"phone_auth_enabled":false}');
        INSERT INTO shopping_drops(slug,title,starts_at,ends_at,product_ids,published)
            VALUES ('fixture-drop','Office Edit',now(),now()+interval '1 day',ARRAY['catalog-new'],true);
        INSERT INTO orders(id,customer_email) VALUES ('source-order','private@example.invalid');`)
	exec(target, `INSERT INTO products(id,name) VALUES ('staging-only','Leave in staging');`)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	if err := migrate(ctx, source, target, false, false, catalogTables, io.Discard); err != nil {
		t.Fatal(err)
	}
	count(target, "SELECT count(*) FROM products WHERE id='catalog-new'", 0)
	if err := migrate(ctx, source, target, true, false, catalogTables, io.Discard); err == nil {
		t.Fatal("applied a conflicting catalog without approval")
	}
	count(target, "SELECT count(*) FROM products WHERE id='catalog-new'", 0)

	exec(target, `INSERT INTO coupons(id,code,user_id) VALUES ('stage-private','TEST-PUBLIC','other-user');`)
	if err := migrate(ctx, source, target, true, true, catalogTables, io.Discard); err == nil {
		t.Fatal("overwrote a private staging coupon")
	}
	count(target, "SELECT count(*) FROM products WHERE id='catalog-new'", 0)
	exec(target, `DELETE FROM coupons WHERE id='stage-private';`)
	for range 2 {
		if err := migrate(ctx, source, target, true, true, catalogTables, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	count(target, "SELECT count(*) FROM products WHERE id IN ('catalog-new','staging-only')", 2)
	count(target, "SELECT stock FROM products WHERE id='1'", 19)
	count(target, "SELECT count(*) FROM product_images WHERE product_id='catalog-new'", 1)
	count(target, "SELECT used_count FROM coupons WHERE code='TEST-PUBLIC'", 0)
	count(target, "SELECT count(*) FROM coupons WHERE id IN ('bound','email','cp_gift_order')", 0)
	count(target, "SELECT count(*) FROM system_config WHERE key='homepage_config' AND NOT (value::jsonb ? 'reviews')", 1)
	count(target, "SELECT count(*) FROM system_config WHERE key='auth_config'", 0)
	count(target, "SELECT count(*) FROM shopping_drops WHERE slug='fixture-drop' AND NOT published", 1)
	count(target, "SELECT count(*) FROM orders", 0)
	count(source, "SELECT count(*) FROM orders WHERE id='source-order'", 1)
}

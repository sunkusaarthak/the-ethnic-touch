package repository

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"sync"
	"testing"
	"time"

	"ethnictouch/internal/models"
	"github.com/lib/pq"
)

func tryAtHomeTestDB(t *testing.T) *sql.DB {
	t.Helper()
	dsn := os.Getenv("TRY_AT_HOME_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TRY_AT_HOME_TEST_DATABASE_URL to run PostgreSQL integration tests")
	}
	dbURL, err := url.Parse(dsn)
	if err != nil || (dbURL.Scheme != "postgres" && dbURL.Scheme != "postgresql") {
		t.Fatal("expected a PostgreSQL URL")
	}
	base, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { base.Close() })

	schema := pq.QuoteIdentifier(newTryAtHomeID("test_"))
	if _, err := base.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := base.Exec("DROP SCHEMA " + schema + " CASCADE"); err != nil {
			t.Error(err)
		}
	})
	params := dbURL.Query()
	params.Set("search_path", schema)
	dbURL.RawQuery = params.Encode()
	db, err := sql.Open("postgres", dbURL.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestTryAtHomePostgresTransactions(t *testing.T) {
	db := tryAtHomeTestDB(t)
	require := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ctx := context.Background()
	require(runMigrations(db))
	_, err := db.Exec(`INSERT INTO products (id, name, price, stock, sizes_stock, color) VALUES
		('main', 'Main product', 900, 10, '{"M":10}', 'Pine'),
		('a', 'Trial A', 350, 1, '{"M":1}', 'Rose'),
		('b', 'Trial B', 400, 1, '{"M":1}', 'Sand');
		INSERT INTO orders (id, customer_email, status, total_amount, discount_amt, coupon_code, created_at)
		VALUES ('legacy', 'legacy@example.com', 'paid', 499, 0, '', '2024-01-01');
	`)
	require(err)
	require(runTryAtHomeMigration(db))
	_, err = db.Exec("ALTER TABLE try_at_home_payments DROP COLUMN last_checked_at")
	require(err)
	require(runTryAtHomeMigration(db))
	repo := NewTryAtHomeRepository(db)
	orders := NewOrderRepository(db)
	legacy, err := orders.GetOrder("legacy")
	require(err)
	if legacy.TryAtHomeFeePaise != 0 || legacy.TotalAmount != 499 {
		t.Fatalf("migration changed legacy order: %+v", legacy)
	}
	require(repo.UpdateSettings(ctx, "admin@example.com", models.TryAtHomeSettings{Enabled: true, MaxItems: 4}))

	mainLine := models.TryAtHomeLine{ProductID: "main", Size: "M"}
	a := models.TryAtHomeVariant{ProductID: "a", Colour: "rose", Size: "M"}
	b := models.TryAtHomeVariant{ProductID: "b", Colour: "sand", Size: "M"}
	for _, change := range []TryAtHomeStockChange{
		{TryAtHomeVariant: models.TryAtHomeVariant{ProductID: "main", Colour: "pine", Size: "M"}, Enabled: true},
		{TryAtHomeVariant: a, Enabled: true, Transfer: 1},
		{TryAtHomeVariant: b, Enabled: true, Transfer: 1},
	} {
		require(repo.ChangeStock(ctx, "admin@example.com", change))
	}
	staleEdit := &models.Product{ID: "a", Name: "Trial A", Price: 350, Stock: 1, Sizes: []string{"M"},
		SizesStock: map[string]int{"M": 1}, Color: "Rose"}
	if err := NewProductRepository(db).UpdateProduct(staleEdit); err == nil {
		t.Fatal("a stale admin form recreated storefront stock already transferred to Try at Home")
	}
	makeOrder := func(uid string, variants ...models.TryAtHomeVariant) *models.Order {
		draft := models.TryAtHomeDraft{UID: uid, Terms: models.TryAtHomeTerms}
		for _, variant := range variants {
			draft.Items = append(draft.Items, models.TryAtHomeDraftItem{
				TryAtHomeSelection: models.TryAtHomeSelection{MainLine: mainLine, Variant: variant},
				PricePaise:         35000,
			})
		}
		draft, err := repo.SaveDraft(ctx, draft)
		require(err)
		return &models.Order{
			ID: "order-" + uid, CustomerEmail: uid + "@example.com", Status: "pending", PaymentMethod: "online",
			CheckoutType: "delivery", TotalAmount: 979, TryAtHome: &draft,
			Items: []models.OrderItem{{ProductID: "main", Size: "M", Quantity: 1, PriceAtQty: 900}},
		}
	}

	first, second := makeOrder("one", a, b), makeOrder("two", a, b)
	var wg sync.WaitGroup
	type outcome struct {
		order *models.Order
		err   error
	}
	results := make(chan outcome, 3)
	for _, order := range []*models.Order{first, first, second} {
		wg.Add(1)
		go func(order models.Order) {
			defer wg.Done()
			results <- outcome{&order, orders.CreateOrderWithTransaction(&order, nil, "")}
		}(*order)
	}
	wg.Wait()
	close(results)
	var winner *models.Order
	failures := 0
	for result := range results {
		if result.err == nil {
			if winner != nil {
				t.Fatal("last units were reserved twice")
			}
			winner = result.order
		} else if errors.Is(result.err, ErrTryAtHomeUnavailable) || errors.Is(result.err, ErrTryAtHomeConflict) {
			failures++
		} else {
			t.Fatal(result.err)
		}
	}
	if winner == nil || failures != 2 {
		t.Fatalf("expected one winner and two conflicts, got %+v and %d", winner, failures)
	}
	var regularStock int
	require(db.QueryRow("SELECT stock FROM products WHERE id = 'main'").Scan(&regularStock))
	if regularStock != 9 {
		t.Fatalf("regular stock = %d, want 9 after both failed attempts roll back", regularStock)
	}
	_, changed, err := orders.RecordCapturedPayment(winner.ID, "pay_main")
	require(err)
	if !changed {
		t.Fatal("first capture did not change main order")
	}
	_, changed, err = orders.RecordCapturedPayment(winner.ID, "pay_main")
	require(err)
	if changed {
		t.Fatal("duplicate main capture changed the order")
	}
	claimed, err := orders.ClaimPendingDeliveryOrders(20, winner.ID)
	require(err)
	if len(claimed) != 0 {
		t.Fatal("carrier claimed a local Try at Home order")
	}
	items, err := repo.Items(ctx, winner.TryAtHome.UID, winner.ID, 0)
	require(err)
	if len(items) != 2 {
		t.Fatalf("items = %d, want 2", len(items))
	}
	unowned, err := repo.Items(ctx, "other-user", winner.ID, items[0].ID)
	require(err)
	if len(unowned) != 0 {
		t.Fatal("another customer could view Try at Home selections")
	}

	prepare := TryAtHomeAction{Action: "prepare", Condition: "Verified SKU, size and colour"}
	require(repo.Transition(ctx, items[0].ID, "staff@example.com", prepare))
	if err := repo.Transition(ctx, items[0].ID, "staff@example.com", TryAtHomeAction{Action: "dispatch"}); !errors.Is(err, ErrTryAtHomeConflict) {
		t.Fatalf("partially packed order was not rejected: %v", err)
	}
	require(repo.Transition(ctx, items[1].ID, "staff@example.com", prepare))
	require(repo.Transition(ctx, items[0].ID, "staff@example.com", TryAtHomeAction{Action: "dispatch"}))
	for _, item := range items {
		require(repo.Transition(ctx, item.ID, "staff@example.com", TryAtHomeAction{Action: "handover", Condition: "Handed over in good condition"}))
	}
	if _, err := repo.BeginPurchase(ctx, "other-user", items[0].ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("customer ownership check failed: %v", err)
	}
	buy, err := repo.BeginPurchase(ctx, winner.TryAtHome.UID, items[0].ID)
	require(err)
	if buy.AmountPaise != 27100 || buy.CreditPaise != models.TryAtHomeFeePaise {
		t.Fatalf("unexpected first purchase: %+v", buy)
	}
	if _, err := repo.BeginPurchase(ctx, winner.TryAtHome.UID, items[1].ID); err == nil {
		t.Fatal("second item took available credit while the first payment was pending")
	}
	require(repo.AttachPurchase(ctx, buy.Receipt, "order_try_payment"))
	for range 2 {
		require(repo.RecordPaymentFailure(ctx, "order_try_payment", "pay_declined", buy.AmountPaise))
	}
	_, err = db.Exec(`CREATE FUNCTION test_reject_sale() RETURNS TRIGGER LANGUAGE plpgsql AS $$
		BEGIN IF NEW.id LIKE 'tah_buy_%' THEN RAISE EXCEPTION 'simulated write failure'; END IF; RETURN NEW; END $$;
		CREATE TRIGGER test_reject_sale BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION test_reject_sale();`)
	require(err)
	if _, err := repo.RecordPurchase(ctx, buy.Receipt, "pay_try_payment", buy.AmountPaise); err == nil {
		t.Fatal("conversion succeeded despite a sale-write failure")
	}
	pending, err := repo.Purchase(ctx, winner.TryAtHome.UID, buy.Receipt)
	require(err)
	if pending.Status != "pending" || pending.ProviderPaymentID != "" {
		t.Fatalf("partial conversion transaction persisted: %+v", pending)
	}
	_, err = db.Exec("DROP TRIGGER test_reject_sale ON orders; DROP FUNCTION test_reject_sale()")
	require(err)
	if status, err := repo.RecordPurchase(ctx, buy.Receipt, "pay_try_payment", buy.AmountPaise); status != "paid" || err != nil {
		t.Fatalf("capture = %q, %v", status, err)
	}
	if status, err := repo.RecordPurchase(ctx, buy.Receipt, "pay_try_payment", buy.AmountPaise); status != "paid" || err != nil {
		t.Fatalf("duplicate capture = %q, %v", status, err)
	}
	conversion, err := orders.GetOrder(buy.Receipt)
	require(err)
	if !conversion.TryAtHomeSale || conversion.TotalAmount != 271 || len(conversion.Items) != 1 {
		t.Fatalf("incorrect conversion sale: %+v", conversion)
	}

	later, err := repo.BeginPurchase(ctx, winner.TryAtHome.UID, items[1].ID)
	require(err)
	if later.CreditPaise != 0 {
		t.Fatalf("duplicate credit: %+v", later)
	}
	require(repo.ClosePurchase(ctx, later, false))
	require(repo.RequestReturn(ctx, winner.TryAtHome.UID, items[1].ID))
	require(repo.Transition(ctx, items[1].ID, "admin@example.com", TryAtHomeAction{Action: "return", Condition: "Passed inspection"}))
	if err := repo.Transition(ctx, items[1].ID, "admin@example.com", TryAtHomeAction{Action: "return", Condition: "Replay"}); !errors.Is(err, ErrTryAtHomeConflict) {
		t.Fatalf("duplicate stock release: %v", err)
	}
	report, err := repo.Report(ctx)
	require(err)
	if report.Selections != 2 || report.Conversions != 1 || report.FeePaise != 7900 || report.CreditPaise != 7900 ||
		report.FailedPayments != 1 {
		t.Fatalf("incorrect report: %+v", report)
	}
	for range 2 {
		known, err := repo.Refund(ctx, "rfnd_1", "pay_main", 90000)
		require(err)
		if !known {
			t.Fatal("original payment refund not recognized")
		}
	}
	var refundCount int
	require(db.QueryRow("SELECT COUNT(*) FROM try_at_home_refunds").Scan(&refundCount))
	if refundCount != 1 {
		t.Fatalf("refund replay created %d records", refundCount)
	}

	returned := makeOrder("buyer-to-cancel", items[1].TryAtHomeVariant)
	returned.CreatedAt = time.Now().Add(-31 * time.Minute).UTC().Format(time.RFC3339)
	require(orders.CreateOrderWithTransaction(returned, nil, ""))
	require(orders.CancelPendingOrder(returned.ID))
	require(orders.CancelPendingOrder(returned.ID))
	released, err := repo.Items(ctx, "buyer-to-cancel", returned.ID, 0)
	require(err)
	if len(released) != 1 || released[0].Status != "CANCELLED" {
		t.Fatalf("cancellation did not release reservation: %+v", released)
	}

	expiring := makeOrder("buyer-to-expire", items[1].TryAtHomeVariant)
	require(orders.CreateOrderWithTransaction(expiring, nil, ""))
	_, _, err = orders.RecordCapturedPayment(expiring.ID, "pay_expiring")
	require(err)
	active, err := repo.Items(ctx, "buyer-to-expire", expiring.ID, 0)
	require(err)
	require(repo.Transition(ctx, active[0].ID, "staff@example.com", prepare))
	require(repo.Transition(ctx, active[0].ID, "staff@example.com", TryAtHomeAction{Action: "dispatch"}))
	require(repo.Transition(ctx, active[0].ID, "staff@example.com", TryAtHomeAction{Action: "handover", Condition: "Good"}))
	_, err = db.Exec(`UPDATE try_at_home_items SET handed_over_at = NOW() - INTERVAL '49 hours' WHERE id = $1`, active[0].ID)
	require(err)
	require(repo.ExpireItems(ctx))
	if _, err := repo.BeginPurchase(ctx, "buyer-to-expire", active[0].ID); !errors.Is(err, ErrTryAtHomeUnavailable) {
		t.Fatalf("expired purchase was not rejected: %v", err)
	}
	var available int
	require(db.QueryRow("SELECT available FROM try_at_home_variants WHERE product_id = $1", active[0].ProductID).Scan(&available))
	if available != 0 {
		t.Fatal("expiry added stock before physical return")
	}
}

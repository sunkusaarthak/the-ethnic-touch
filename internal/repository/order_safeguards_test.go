package repository

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"ethnictouch/internal/models"
	"github.com/lib/pq"
)

// Every connection uses a fresh schema, including the competing transactions.
func TestOrderSafeguardsPostgres(t *testing.T) {
	raw := os.Getenv("TET_TEST_POSTGRES_URL")
	if raw == "" {
		t.Skip("set TET_TEST_POSTGRES_URL to a disposable PostgreSQL database")
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	root, err := sql.Open("postgres", raw)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	schema := "order_test_" + strings.ToLower(rand.Text())
	if _, err = root.Exec("CREATE SCHEMA " + pq.QuoteIdentifier(schema)); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := root.Exec("DROP SCHEMA " + pq.QuoteIdentifier(schema) + " CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, err := sql.Open("postgres", u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := runMigrations(db); err != nil {
		t.Fatal(err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	count := func(query string, want int) {
		t.Helper()
		var got int
		if err := db.QueryRow(query).Scan(&got); err != nil || got != want {
			t.Fatalf("%s: got %d want %d: %v", query, got, want, err)
		}
	}
	repo := NewOrderRepository(db)
	ctx := context.Background()
	addOrder := func(id, status, uid string) {
		exec("INSERT INTO orders(id,status,checkout_user_id,customer_email,total_amount,discount_amt,coupon_code,created_at) VALUES($1,$2,$3,'shared@example.invalid',499,0,'','2026-01-01')", id, status, uid)
	}
	addOrder("review", "payment_review", "buyer")
	addOrder("refund", "refunded", "buyer")
	addOrder("offline", "pending_payment", "")
	t.Run("instant delivery and historical policy migration", func(t *testing.T) {
		const id = "instant-history"
		addOrder(id, "dispatched_instant", "instant-customer")
		t.Cleanup(func() { exec("DELETE FROM orders WHERE id=$1", id) })
		delivered := time.Now().UTC().Add(-time.Hour).Truncate(time.Microsecond)
		exec("UPDATE orders SET checkout_type='hyderabad_instant', created_at=$2 WHERE id=$1", id, delivered.Add(-time.Hour).Format(time.RFC3339Nano))
		for i := 0; i < 2; i++ {
			if err := repo.ConfirmInstantDelivery(ctx, id, "operator", delivered); err != nil {
				t.Fatal(err)
			}
		}
		count("SELECT count(*) FROM orders WHERE id='instant-history' AND delivery_confirmed_by='operator' AND delivery_time_source='staff'", 1)
		exec("UPDATE orders SET status='shipped', tracking_number='instant-awb', delivered_at=NULL, delivery_time_source=NULL WHERE id=$1", id)
		if err := repo.ApplyCarrierTrackingUpdate(id, "delivered", "instant-awb", delivered.Format(time.RFC3339Nano)); err != nil {
			t.Fatal(err)
		}
		count("SELECT count(*) FROM order_tracking_events WHERE order_id='instant-history' AND status='delivered'", 1)
		// Recreate an order from before policy snapshots and delivery timestamp tracking.
		exec("ALTER TABLE orders ALTER COLUMN after_sales_policy DROP NOT NULL")
		exec("UPDATE orders SET after_sales_policy=NULL,delivered_at=NULL,delivery_time_source=NULL WHERE id=$1", id)
		for _, launch := range []time.Time{delivered.Add(-24 * time.Hour), delivered.Add(24 * time.Hour)} {
			t.Setenv("AFTER_SALES_POLICY_EFFECTIVE_AT", launch.Format(time.RFC3339))
			if err := runMigrations(db); err != nil {
				t.Fatal(err)
			}
			order, err := repo.GetOrder(id)
			if err != nil {
				t.Fatal(err)
			}
			if order.DeliveredAt == nil || !order.DeliveredAt.Equal(delivered) || order.DeliveryTimeConflict || order.AfterSalesPolicy != models.AfterSalesPolicyVersion {
				t.Fatalf("incorrect historical delivery or policy: %+v", order)
			}
		}
	})
	t.Run("verified delivery evidence", func(t *testing.T) {
		addOrder("delivery-evidence", "shipped", "buyer")
		t.Cleanup(func() {
			if _, err := db.Exec("DELETE FROM orders WHERE id = 'delivery-evidence'"); err != nil {
				t.Error(err)
			}
		})
		delivered := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Microsecond)
		exec(`UPDATE orders SET checkout_type = 'delivery', tracking_number = 'awb', created_at = $1 WHERE id = 'delivery-evidence'`,
			delivered.Add(-time.Hour).Format(time.RFC3339Nano))
		event := models.ShipmentEvent{Status: "delivered", OccurredAt: delivered}
		if err := repo.RecordShipmentEvent("delivery-evidence", "other-awb", event); !errors.Is(err, ErrInvalidShipmentTransition) {
			t.Fatalf("accepted mismatched waybill: %v", err)
		}
		for i := 0; i < 2; i++ {
			if err := repo.RecordShipmentEvent("delivery-evidence", "awb", event); err != nil {
				t.Fatal(err)
			}
		}
		count("SELECT count(*) FROM order_tracking_events WHERE order_id = 'delivery-evidence'", 1)
		event.OccurredAt = delivered.Add(24 * time.Hour)
		if err := repo.RecordShipmentEvent("delivery-evidence", "awb", event); err != nil {
			t.Fatal(err)
		}
		order, err := repo.GetOrder("delivery-evidence")
		if err != nil {
			t.Fatal(err)
		}
		if order.DeliveredAt == nil || !order.DeliveredAt.Equal(delivered) || !order.DeliveryTimeConflict {
			t.Fatalf("expected original delivery fact and date conflict: %+v", order)
		}
	})
	exec("UPDATE orders SET fulfilment_type='PREORDER_STORE_PICKUP' WHERE id='refund'")
	if err := repo.MarkPreorderPickupReady("refund"); !errors.Is(err, ErrInvalidPreorderStatus) {
		t.Fatal("refunded pickup ready", err)
	}
	if err := repo.ConfirmPreorderPickup("refund", "operator", ""); err == nil {
		t.Fatal("collected refunded order")
	}
	exec("INSERT INTO products(id,name,stock,sizes,sizes_stock) VALUES('p','Kurti',3,'L','{\"L\":3}')")
	exec("INSERT INTO order_items(order_id,product_id,quantity,price_at_qty,size) VALUES('review','p',1,499,'L'),('offline','p',1,499,'M')")
	if err := NewProductRepository(db).DeleteProduct("p"); !errors.Is(err, ErrProductHasOrders) {
		t.Fatalf("expected order history to block deletion: %v", err)
	}
	count("SELECT count(*) FROM order_items WHERE product_id='p'", 2)

	addressStore := repo
	addOrder("address-fixture", "paid", "buyer")
	exec("UPDATE orders SET checkout_type='delivery', shipping_address='' WHERE id='address-fixture'")
	for i := 0; i < 3; i++ {
		tasks, err := addressStore.ClaimOrdersNeedingAddressReminder(1, time.Now(), time.Now())
		if err != nil || len(tasks) != 1 || tasks[0].Order.ID != "address-fixture" || tasks[0].ReminderNumber != 1 {
			t.Fatalf("claim reminder attempt %d: %+v, %v", i, tasks, err)
		}
		if err := addressStore.FinishAddressReminder(tasks[0], i == 2); err != nil {
			t.Fatal(err)
		}
		if i < 2 {
			count("SELECT address_reminder_count FROM orders WHERE id='address-fixture'", 0)
			exec("UPDATE order_confirmation_jobs SET available_at=now() WHERE order_id='address-fixture'")
		}
	}
	count("SELECT address_reminder_count FROM orders WHERE id='address-fixture'", 1)
	if err := addressStore.UpdateOrderShippingAddress("address-fixture", "Buyer", "9999999999", "Original address", "Hyderabad", "Telangana"); err != nil {
		t.Fatal(err)
	}
	exec("UPDATE orders SET status='dispatching' WHERE id='address-fixture'")
	if err := addressStore.UpdateOrderShippingAddress("address-fixture", "Buyer", "9999999999", "Changed address", "Hyderabad", "Telangana"); !errors.Is(err, ErrShippingAddressConflict) {
		t.Fatalf("running dispatch accepted address change: %v", err)
	}
	count("SELECT count(*) FROM orders WHERE id='address-fixture' AND shipping_address='Original address'", 1)

	addOrder("pickup-ready-fixture", "paid", "buyer")
	exec("UPDATE orders SET fulfilment_type='PREORDER_STORE_PICKUP' WHERE id='pickup-ready-fixture'")
	for i := 0; i < 2; i++ {
		if err := repo.MarkPreorderPickupReady("pickup-ready-fixture"); err != nil {
			t.Fatal(err)
		}
	}
	count("SELECT count(*) FROM order_confirmation_jobs WHERE order_id='pickup-ready-fixture' AND kind='preorder_ready_email'", 1)
	job := OrderConfirmationJob{OrderID: "pickup-ready-fixture", Kind: "preorder_ready_email", Attempts: 1}
	exec("UPDATE order_confirmation_jobs SET attempts=1 WHERE order_id='pickup-ready-fixture'")
	if err := repo.FinishConfirmationJob(ctx, job, errors.New("provider failed")); err != nil {
		t.Fatal(err)
	}
	count("SELECT count(*) FROM orders WHERE id='pickup-ready-fixture' AND pickup_notification_sent", 0)
	if err := repo.FinishConfirmationJob(ctx, job, nil); err != nil {
		t.Fatal(err)
	}
	count("SELECT count(*) FROM orders WHERE id='pickup-ready-fixture' AND pickup_notification_sent", 1)

	if err := repo.ConfirmPreorderPickup("pickup-ready-fixture", "operator", ""); err != nil {
		t.Fatal(err)
	}
	if err := repo.ConfirmPreorderPickup("pickup-ready-fixture", "operator", ""); !errors.Is(err, ErrAlreadyCollected) {
		t.Fatalf("expected repeat scan sentinel, got %v", err)
	}
	count("SELECT count(*) FROM order_confirmation_jobs WHERE order_id='pickup-ready-fixture' AND kind='preorder_collected_email'", 1)
	count("SELECT count(*) FROM preorder_pickup_audit WHERE order_id='pickup-ready-fixture' AND action='COLLECTED'", 1)
	exec("DELETE FROM orders WHERE id IN ('address-fixture','pickup-ready-fixture')")
	exec("UPDATE orders SET checkout_type='pickup',payment_method='offline_qr' WHERE id='offline'")
	if err := repo.ConfirmStorePickup("offline"); err == nil {
		t.Fatal("missing size collected")
	}
	count("SELECT stock FROM products WHERE id='p'", 3)
	count("SELECT count(*) FROM orders WHERE id='offline' AND status='pending_payment'", 1)
	exec("UPDATE orders SET razorpay_payment_id='pay_fixture' WHERE id='review'")
	start := make(chan struct{})
	results := make(chan error, 2)
	for range 2 {
		go func() {
			<-start
			results <- repo.ResolvePaymentReview(ctx, "review", "pay_fixture", "admin", "fulfill", "")
		}()
	}
	close(start)
	successes := 0
	for range 2 {
		err := <-results
		if err == nil {
			successes++
		} else if !errors.Is(err, ErrPaymentReviewConflict) {
			t.Fatal(err)
		}
	}
	if successes != 1 {
		t.Fatalf("successful resolutions %d", successes)
	}
	count("SELECT stock FROM products WHERE id='p'", 2)
	count("SELECT count(*) FROM order_confirmation_jobs WHERE order_id='review'", 4)
	count("SELECT count(*) FROM order_payment_resolution", 1)
	addOrder("review2", "payment_review", "other")
	addOrder("sent", "shipped", "other")
	for uid, want := range map[string]int{"buyer": 2, "other": 2, "new-account": 0} {
		rows, err := repo.GetAllOrders(models.OrderListScope{UserID: uid})
		if err != nil || len(rows) != want {
			t.Fatalf("history %s: %d, %v", uid, len(rows), err)
		}
		for _, o := range rows {
			if o.CheckoutUserID != uid {
				t.Fatal("cross-account order")
			}
		}
	}
	rows, total, err := repo.GetOrdersPaginated(models.OrderListScope{}, 1, 0, "", "actual", "all")
	if err != nil || len(rows) != 1 || total != 2 {
		t.Fatalf("confirmed page: %d/%d: %v", len(rows), total, err)
	}
	exec("UPDATE products SET sizes='M',sizes_stock='{\"M\":2}' WHERE id='p'")
	if err := repo.ConfirmStorePickup("offline"); err != nil {
		t.Fatal(err)
	}
	if err := repo.RetryOrderSpinCredit(ctx, "offline"); err == nil {
		t.Fatal("unlinked spin marked complete")
	}
	_, total, err = repo.GetOrdersPaginated(models.OrderListScope{}, 10, 0, "", "spin_review", "all")
	if err != nil || total != 1 {
		t.Fatalf("reconciliation queue: %d %v", total, err)
	}
	exec("INSERT INTO profiles(user_id,full_name,phone,address,city,state,zip_code,created_at,updated_at) VALUES('verified','','','','','','','','')")
	// Jobs completed by the previous worker must also be recoverable.
	exec("UPDATE order_confirmation_jobs SET completed_at=now() WHERE order_id='offline' AND kind='spin'")
	script, err := os.ReadFile("../../scripts/link_verified_order.sql")
	if err != nil {
		t.Fatal(err)
	}
	_, statement, ok := strings.Cut(string(script), "WITH linked AS")
	if !ok {
		t.Fatal("missing ownership link statement")
	}
	statement = strings.NewReplacer(":'verified_uid'", "$1", ":'order_id'", "$2").Replace("WITH linked AS" + statement)
	var linked string
	var requeued bool
	if err := db.QueryRow(statement, "verified", "offline").Scan(&linked, &requeued); err != nil || linked != "offline" || !requeued {
		t.Fatalf("link and requeue: %q %v %v", linked, requeued, err)
	}
	if err := db.QueryRow(statement, "verified", "offline").Scan(&linked, &requeued); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("repeat ownership link: %v", err)
	}
	for range 2 {
		if err := repo.RetryOrderSpinCredit(ctx, "offline"); err != nil {
			t.Fatal(err)
		}
	}
	count("SELECT available_spins FROM profiles WHERE user_id='verified'", 1)

	t.Run("shopping alerts and verified fit reviews", func(t *testing.T) {
		testShoppingGrowth(t, db)
	})
}

func testShoppingGrowth(t *testing.T, db *sql.DB) {
	ctx := context.Background()
	products := NewProductRepository(db)
	product := &models.Product{
		ID: "growth", Name: "Office kurthi", Sizes: []string{"M", "L"}, SizesStock: map[string]int{"M": 0, "L": 1},
		Fit: &models.ProductFit{Notes: "Straight fit", Measurements: map[string]models.GarmentMeasurements{"M": {BustCM: 96}}},
	}
	if err := products.CreateProduct(product); err != nil {
		t.Fatal(err)
	}
	loaded, err := products.GetProductByID(product.ID)
	if err != nil || loaded.Fit.Measurements["M"].BustCM != 96 {
		t.Fatalf("fit round trip: %+v %v", loaded, err)
	}
	store := ShoppingAlerts{DB: db}
	checkPromotion := func(uid, email string, want bool) {
		t.Helper()
		enabled, err := store.WantsPromotionalEmail(ctx, uid, email)
		if err != nil || enabled != want {
			t.Fatalf("promotional preference: enabled=%v want=%v error=%v", enabled, want, err)
		}
	}
	checkPromotion("shopper", "shopper@example.invalid", false)
	if err := store.SetPromotionalEmail(ctx, "shopper", "shopper@example.invalid", true); err != nil {
		t.Fatal(err)
	}
	checkPromotion("shopper", "shopper@example.invalid", true)
	checkPromotion("shopper", "changed@example.invalid", false)
	checkPromotion("other", "shopper@example.invalid", false)
	if err := store.SetPromotionalEmail(ctx, "shopper", "shopper@example.invalid", false); err != nil {
		t.Fatal(err)
	}
	checkPromotion("shopper", "shopper@example.invalid", false)
	subscribe := func(id, user, size string, want bool) {
		t.Helper()
		saved, err := store.Subscribe(ctx, id, user, user+"@example.invalid", product.ID, size, "")
		if err != nil || saved != want {
			t.Fatalf("subscribe %s: %v, %v", size, saved, err)
		}
	}
	subscribe("m-alert", "shopper", "M", true)
	subscribe("duplicate", "shopper", "M", true)
	subscribe("l-alert", "shopper", "L", false)
	subscribe("cancelled", "other", "M", true)
	if err := store.Cancel(ctx, "other", product.ID, "M", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("sold out variant was claimed: %v", err)
	}
	product.SizesStock["M"] = 1
	product.Fit = nil
	if err := products.UpdateProduct(product); err != nil {
		t.Fatal(err)
	}
	loaded, err = products.GetProductByID(product.ID)
	if err != nil || loaded.Fit.Notes != "Straight fit" {
		t.Fatalf("fit lost on legacy edit: %+v %v", loaded, err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("restock claimed immediately: %v", err)
	}
	if _, err := db.Exec("UPDATE shopping_alerts SET restocked_at=now()-interval '5 hours 1 minute' WHERE id='m-alert'"); err != nil {
		t.Fatal(err)
	}
	product.SizesStock["M"] = 0
	if err := products.UpdateProduct(product); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("alert claimed for a size that sold out: %v", err)
	}
	product.SizesStock["M"] = 1
	if err := products.UpdateProduct(product); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("second restock did not restart the wait: %v", err)
	}
	if _, err := db.Exec("UPDATE shopping_alerts SET restocked_at=now()-interval '5 hours 1 minute' WHERE id='m-alert'"); err != nil {
		t.Fatal(err)
	}
	job, err := store.Claim(ctx)
	if err != nil || job.ID != "m-alert" || job.Size != "M" {
		t.Fatalf("wrong restock recipient: %+v %v", job, err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("leased alert claimed twice: %v", err)
	}
	if err := store.Finish(ctx, job, true); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("sent alert claimed again: %v", err)
	}

	now := time.Now().UTC()
	drop := ShoppingDrop{Slug: "weekend", Title: "Weekend Edit", StartsAt: now.Add(time.Hour), EndsAt: now.Add(2 * time.Hour), ProductIDs: []string{"missing"}, Published: true}
	if err := store.SaveDrop(ctx, drop); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("missing drop product: %v", err)
	}
	drop.ProductIDs = []string{product.ID}
	if err := store.SaveDrop(ctx, drop); err != nil {
		t.Fatal(err)
	}
	if saved, err := store.Subscribe(ctx, "drop-alert", "shopper", "shopper@example.invalid", "", "", drop.Slug); err != nil || !saved {
		t.Fatalf("subscribe drop: %v %v", saved, err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("drop claimed before launch: %v", err)
	}
	drop.StartsAt = now.Add(-time.Minute)
	if err := store.SaveDrop(ctx, drop); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("live drop claimed before the five-hour wait: %v", err)
	}
	drop.StartsAt = now.Add(-6 * time.Hour)
	drop.EndsAt = now.Add(-time.Minute)
	if err := store.SaveDrop(ctx, drop); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Claim(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("ended drop was claimed: %v", err)
	}
	drop.EndsAt = now.Add(time.Hour)
	if err := store.SaveDrop(ctx, drop); err != nil {
		t.Fatal(err)
	}
	if job, err := store.Claim(ctx); err != nil || job.ID != "drop-alert" {
		t.Fatalf("live drop: %+v %v", job, err)
	}

	if _, err := db.Exec("INSERT INTO orders(id,checkout_user_id,status) VALUES ('growth-order','shopper','delivered')"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO order_items(order_id,product_id,quantity) VALUES ('growth-order',$1,1)", product.ID); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		uid  string
		want bool
	}{{"shopper", true}, {"other", false}} {
		review := models.ProductReview{ProductID: product.ID, ReviewerUID: tc.uid, UserName: tc.uid, UserEmail: "shared@example.invalid", Rating: 5, Fit: "true", Comment: "Fit well", CreatedAt: now.Format(time.RFC3339)}
		if err := products.CreateReview(&review); err != nil || review.VerifiedPurchase != tc.want {
			t.Fatalf("review badge for %s: %v, %v", tc.uid, review.VerifiedPurchase, err)
		}
	}
	// Simulate an older schema with a malformed review after the valid rows.
	if _, err := db.Exec("ALTER TABLE product_reviews ALTER COLUMN fit DROP NOT NULL"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO product_reviews(product_id,user_name,user_email,rating,comment,created_at,fit)
        VALUES($1,'Legacy','legacy@example.invalid',5,'Legacy review','2000-01-01',NULL)`, product.ID); err != nil {
		t.Fatal(err)
	}
	if rows, err := products.GetReviews(product.ID); err == nil || len(rows) != 0 {
		t.Fatalf("expected review scan failure without partial results, got %d rows and error %v", len(rows), err)
	}

}

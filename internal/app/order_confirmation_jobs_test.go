package app

import (
	"context"
	"errors"
	"testing"

	"ethnictouch/internal/handlers"
	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
	"ethnictouch/internal/service"
)

type fixtureConfirmationOrders struct{ status string }

func (f fixtureConfirmationOrders) GetOrder(id string) (*models.Order, error) {
	return &models.Order{ID: id, Status: f.status, Items: []models.OrderItem{{ProductID: "fixture"}}}, nil
}
func (fixtureConfirmationOrders) RetryOrderGift(*models.Order) error { return nil }

type fixtureConfirmationEmail struct {
	service.EmailService
	attempts int
}

func (*fixtureConfirmationEmail) IsConfigured() bool { return true }
func (f *fixtureConfirmationEmail) SendOrderConfirmation(order *models.Order) error {
	f.attempts++
	if order.Status != "paid" {
		return errors.New("confirmation lost the paid status")
	}
	if f.attempts == 1 {
		return errors.New("temporary provider failure")
	}
	return nil
}

func TestOrderConfirmationRetriesEmailAndSkipsCancelledPickup(t *testing.T) {
	email := &fixtureConfirmationEmail{}
	job := repository.OrderConfirmationJob{OrderID: "fixture", Kind: "email"}
	ctx := context.Background()
	snapshot := func(context.Context, repository.OrderConfirmationJob, *models.Order) error { return nil }
	orders := fixtureConfirmationOrders{status: "shipped"}
	if err := processOrderConfirmationJob(ctx, job, orders, email, handlers.OrderPush{}, snapshot); err == nil {
		t.Fatal("temporary provider error was swallowed")
	}
	if err := processOrderConfirmationJob(ctx, job, orders, email, handlers.OrderPush{}, snapshot); err != nil {
		t.Fatal(err)
	}
	job.Kind = "pickup_email"
	if err := processOrderConfirmationJob(ctx, job, fixtureConfirmationOrders{status: "cancelled"}, email, handlers.OrderPush{}, snapshot); err != nil || email.attempts != 2 {
		t.Fatalf("cancelled pickup generated an email: %v", err)
	}
}

func (f *fixtureConfirmationEmail) SendPreorderReady(order *models.Order) error {
	f.attempts++
	if f.attempts == 1 {
		return errors.New("temporary provider failure")
	}
	return nil
}

func TestPreorderReadyJobRetriesProviderFailure(t *testing.T) {
	email := &fixtureConfirmationEmail{}
	ctx := context.Background()
	job := repository.OrderConfirmationJob{OrderID: "fixture", Kind: "preorder_ready_email"}
	snapshot := func(context.Context, repository.OrderConfirmationJob, *models.Order) error { return nil }
	orders := fixtureConfirmationOrders{status: models.PreorderStatusReadyForPickup}
	if err := processOrderConfirmationJob(ctx, job, orders, email, handlers.OrderPush{}, snapshot); err == nil {
		t.Fatal("provider failure was swallowed")
	}
	if err := processOrderConfirmationJob(ctx, job, orders, email, handlers.OrderPush{}, snapshot); err != nil {
		t.Fatal(err)
	}
	if err := processOrderConfirmationJob(ctx, job, fixtureConfirmationOrders{status: models.PreorderStatusCollected}, email, handlers.OrderPush{}, snapshot); err != nil || email.attempts != 2 {
		t.Fatalf("collected preorder triggered a send: %v", err)
	}
}

func (f *fixtureConfirmationEmail) SendOrderPickedUp(order *models.Order) error {
	f.attempts++
	if order.Status != models.PreorderStatusCollected {
		return errors.New("collection email lost collected status")
	}
	return nil
}

func TestCollectionJobUsesCollectionEmail(t *testing.T) {
	email := &fixtureConfirmationEmail{}
	snapshot := func(context.Context, repository.OrderConfirmationJob, *models.Order) error { return nil }
	ctx := context.Background()
	job := repository.OrderConfirmationJob{OrderID: "fixture", Kind: "preorder_collected_email"}
	if err := processOrderConfirmationJob(ctx, job, fixtureConfirmationOrders{status: models.PreorderStatusReadyForPickup}, email, handlers.OrderPush{}, snapshot); err != nil || email.attempts != 0 {
		t.Fatalf("email attempted before collection: %v", err)
	}
	if err := processOrderConfirmationJob(ctx, job, fixtureConfirmationOrders{status: models.PreorderStatusCollected}, email, handlers.OrderPush{}, snapshot); err != nil || email.attempts != 1 {
		t.Fatalf("collection email attempts=%d, error=%v", email.attempts, err)
	}
}

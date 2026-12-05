package app

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"ethnictouch/internal/handlers"
	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
	"ethnictouch/internal/service"
)

type confirmationJobs interface {
	ClaimConfirmationJob(context.Context) (*repository.OrderConfirmationJob, error)
	FinishConfirmationJob(context.Context, repository.OrderConfirmationJob, error) error
	RetryOrderSpinCredit(context.Context, string) error
	SaveConfirmationEmail(context.Context, repository.OrderConfirmationJob, *models.Order) error
}

type confirmationOrders interface {
	GetOrder(string) (*models.Order, error)
	RetryOrderGift(*models.Order) error
}

func runOrderConfirmationJobs(ctx context.Context, logger *slog.Logger, jobs confirmationJobs, orders confirmationOrders, email service.EmailService, push handlers.OrderPush) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		job, err := jobs.ClaimConfirmationJob(ctx)
		if err == nil && job != nil {
			var deliveryErr error
			if job.Kind == "spin" {
				deliveryErr = jobs.RetryOrderSpinCredit(ctx, job.OrderID)
			} else {
				deliveryErr = processOrderConfirmationJob(ctx, *job, orders, email, push, jobs.SaveConfirmationEmail)
			}
			if deliveryErr != nil {
				logger.Warn("Order confirmation job will retry", "order_id", job.OrderID, "kind", job.Kind, "attempt", job.Attempts, "error", deliveryErr)
			}
			if err := jobs.FinishConfirmationJob(ctx, *job, deliveryErr); err != nil && ctx.Err() == nil {
				logger.Error("Could not record order confirmation attempt", "order_id", job.OrderID, "error", err)
			}
			continue
		}
		if err != nil && ctx.Err() == nil {
			logger.Warn("Could not claim order confirmation work", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func processOrderConfirmationJob(ctx context.Context, job repository.OrderConfirmationJob, orders confirmationOrders, email service.EmailService, push handlers.OrderPush, snapshot func(context.Context, repository.OrderConfirmationJob, *models.Order) error) error {
	if job.Kind == "push" {
		return push.Notify(ctx, job.OrderID)
	}
	order, err := orders.GetOrder(job.OrderID)
	if err != nil {
		return err
	}
	if job.Kind == "preorder_ready_email" || job.Kind == "preorder_collected_email" {
		ready := job.Kind == "preorder_ready_email"
		if (ready && (order.Status != models.PreorderStatusReadyForPickup || order.PickupNotificationSent)) ||
			(!ready && order.Status != models.PreorderStatusCollected) {
			return nil
		}
		if !email.IsConfigured() {
			return errors.New("order email provider is unconfigured")
		}
		if job.EmailOrder != nil {
			order = job.EmailOrder
		} else if err := snapshot(ctx, job, order); err != nil {
			return err
		}
		if ready {
			return email.SendPreorderReady(order)
		}
		return email.SendOrderPickedUp(order)
	}
	if job.Kind == "gift" {
		return orders.RetryOrderGift(order)
	}
	if job.Kind == "pickup_email" {
		if order.Status != "pending_payment" {
			return nil
		}
	} else {
		// A shipment or pickup may have advanced the status before the worker ran.
		order.Status = "paid"
	}
	if !email.IsConfigured() {
		return errors.New("order email provider is unconfigured")
	}
	if job.EmailOrder != nil {
		return email.SendOrderConfirmation(job.EmailOrder)
	}
	if len(order.Items) == 0 {
		return errors.New("could not load the order items for confirmation")
	}
	if err := snapshot(ctx, job, order); err != nil {
		return err
	}
	return email.SendOrderConfirmation(order)
}

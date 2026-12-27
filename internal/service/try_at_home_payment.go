package service

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"ethnictouch/internal/models"
)

func (s *TryAtHomeService) BeginPurchase(ctx context.Context, uid string, itemID int64) (models.TryAtHomePayment, error) {
	p, err := s.Repo.BeginPurchase(ctx, uid, itemID)
	if err != nil || p.ProviderOrderID != "" {
		return p, err
	}
	providerID, err := createTryAtHomeRazorpayOrder(p.AmountPaise, p.Receipt)
	if err != nil {
		return p, err
	}
	if err := s.Repo.AttachPurchase(ctx, p.Receipt, providerID); err != nil {
		return p, err
	}
	p.ProviderOrderID = providerID
	return p, nil
}

func (s *TryAtHomeService) VerifyPurchase(ctx context.Context, uid, receipt string, req models.OrderVerifyRequest) (string, error) {
	p, err := s.Repo.Purchase(ctx, uid, receipt)
	if err != nil {
		return "", err
	}
	if req.Mock || p.ProviderOrderID == "" || req.RazorpayOrderID != p.ProviderOrderID ||
		!strings.HasPrefix(req.RazorpayPaymentID, "pay_") ||
		!checkRazorpaySignature(p.ProviderOrderID+"|"+req.RazorpayPaymentID, req.RazorpaySignature, os.Getenv("RAZORPAY_KEY_SECRET")) {
		return "", errors.New("Invalid Try at Home payment verification details.")
	}
	var payment RazorpayPayment
	if err := fetchRazorpay("payments/"+url.PathEscape(req.RazorpayPaymentID), &payment); err != nil {
		return "", ErrPaymentNeedsConfirmation
	}
	if payment.ID != req.RazorpayPaymentID {
		return "", errors.New("Payment ID does not match this Try at Home purchase.")
	}
	return s.recordPurchase(ctx, p, payment)
}

func (s *TryAtHomeService) Capture(ctx context.Context, payment RazorpayPayment) (bool, error) {
	p, err := s.Repo.PurchaseByProviderOrder(ctx, payment.OrderID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	_, err = s.recordPurchase(ctx, p, payment)
	return true, err
}

func (s *TryAtHomeService) RecordPaymentFailure(ctx context.Context, payment RazorpayPayment) error {
	if payment.Status != "failed" || payment.Captured || payment.Currency != "INR" ||
		!strings.HasPrefix(payment.OrderID, "order_") || !strings.HasPrefix(payment.ID, "pay_") || payment.Amount <= 0 {
		return nil
	}
	return s.Repo.RecordPaymentFailure(ctx, payment.OrderID, payment.ID, payment.Amount)
}

func (s *TryAtHomeService) recordPurchase(ctx context.Context, p models.TryAtHomePayment, payment RazorpayPayment) (string, error) {
	if p.ProviderOrderID == "" || payment.OrderID != p.ProviderOrderID || payment.Currency != "INR" ||
		payment.Amount != p.AmountPaise || !strings.HasPrefix(payment.ID, "pay_") {
		return "", errors.New("Payment does not match the Try at Home purchase.")
	}
	if payment.Status != "captured" || !payment.Captured {
		return "", ErrPaymentNeedsConfirmation
	}
	return s.Repo.RecordPurchase(ctx, p.Receipt, payment.ID, payment.Amount)
}

func (s *TryAtHomeService) ClosePurchase(ctx context.Context, uid, receipt string) error {
	p, err := s.Repo.Purchase(ctx, uid, receipt)
	if err != nil || p.Status != "pending" {
		return err
	}
	return s.reconcilePurchase(ctx, p, false)
}

func (s *TryAtHomeService) Reconcile(ctx context.Context) error {
	payments, err := s.Repo.PendingPurchases(ctx)
	if err != nil {
		return err
	}
	var failures []error
	for _, p := range payments {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := s.reconcilePurchase(ctx, p, true); err != nil && !errors.Is(err, ErrPaymentNeedsConfirmation) {
			failures = append(failures, err)
		}
	}
	failures = append(failures, s.Repo.ExpireItems(ctx), s.Repo.ExpireTickets(ctx))

	if s.Email != nil && s.Email.IsConfigured() {
		if rems, err := s.Repo.DueTicketExpiryReminders(ctx); err != nil {
			failures = append(failures, err)
		} else {
			for _, rem := range rems {
				if err := sendTryOnTicketExpiryEmail(s.Email, s.FrontendURL, rem); err != nil {
					failures = append(failures, err)
					if resetErr := s.Repo.ResetTicketExpiryReminder(ctx, rem.TicketID); resetErr != nil {
						failures = append(failures, resetErr)
					}
				}
			}
		}
		if rems, err := s.Repo.DueItem24hReminders(ctx); err != nil {
			failures = append(failures, err)
		} else {
			for _, rem := range rems {
				if err := sendTryAtHome24hReminderEmail(s.Email, s.FrontendURL, rem); err != nil {
					failures = append(failures, err)
					if resetErr := s.Repo.ResetItem24hReminder(ctx, rem.ItemIDs); resetErr != nil {
						failures = append(failures, resetErr)
					}
				}
			}
		}
	}
	return errors.Join(failures...)
}

func (s *TryAtHomeService) reconcilePurchase(ctx context.Context, p models.TryAtHomePayment, expiredOnly bool) error {
	if p.ProviderOrderID == "" {
		// No checkout can be opened until the provider ID is persisted.
		return s.Repo.ClosePurchase(ctx, p, expiredOnly)
	}
	var payments struct {
		Items []RazorpayPayment `json:"items"`
	}
	if err := fetchRazorpay("orders/"+url.PathEscape(p.ProviderOrderID)+"/payments", &payments); err != nil {
		return fmt.Errorf("%w: %v", ErrPaymentNeedsConfirmation, err)
	}
	for _, payment := range payments.Items {
		if payment.Captured || payment.Status == "captured" {
			_, err := s.recordPurchase(ctx, p, payment)
			return err
		}
	}
	if payments.Items == nil {
		return ErrPaymentNeedsConfirmation
	}
	for _, payment := range payments.Items {
		if payment.Status != "failed" {
			return ErrPaymentNeedsConfirmation
		}
		if err := s.RecordPaymentFailure(ctx, payment); err != nil {
			return err
		}
	}
	return s.Repo.ClosePurchase(ctx, p, expiredOnly)
}

func (s *TryAtHomeService) StartReconciliation(ctx context.Context, onError func(error)) {
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			if err := s.Reconcile(ctx); err != nil && ctx.Err() == nil {
				onError(err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}

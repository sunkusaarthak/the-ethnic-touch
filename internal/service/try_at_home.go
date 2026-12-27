package service

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"strings"
	"time"

	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
)

type TryAtHomeService struct {
	Repo        *repository.TryAtHomeRepository
	Delivery    *TryAtHomeDelivery
	Email       EmailService
	LoadSale    func() (models.Sale, error)
	FrontendURL string
}

func (s *TryAtHomeService) Settings(ctx context.Context) (models.TryAtHomeSettings, error) {
	settings, err := s.Repo.Settings(ctx)
	settings.Enabled = settings.Enabled && s.Configured()
	return settings, err
}

func (s *TryAtHomeService) Configured() bool {
	return s.Delivery != nil && s.Delivery.Configured() &&
		os.Getenv("RAZORPAY_KEY_ID") != "" && os.Getenv("RAZORPAY_KEY_SECRET") != "" &&
		os.Getenv("RAZORPAY_WEBHOOK_SECRET") != ""
}

func (s *TryAtHomeService) ActiveSale() models.Sale {
	if s.LoadSale == nil {
		return models.Sale{}
	}
	sale, err := s.LoadSale()
	if err != nil {
		return models.Sale{}
	}
	return sale
}

func (s *TryAtHomeService) SaveDraft(ctx context.Context, uid string, input models.TryAtHomeDraft, lines []models.TryAtHomeLine) (models.TryAtHomeDraft, error) {
	settings, err := s.Settings(ctx)
	if err != nil {
		return input, err
	}
	if !settings.Enabled {
		return input, repository.ErrTryAtHomeDisabled
	}
	if len(input.Items) > settings.MaxItems || input.Terms != "" && input.Terms != models.TryAtHomeTerms {
		return input, repository.ErrTryAtHomeConflict
	}
	catalog, err := s.Repo.Catalog(ctx, false)
	if err != nil {
		return input, err
	}
	variants := make(map[models.TryAtHomeVariant]models.TryAtHomeCatalogItem, len(catalog))
	products := make(map[string]bool, len(catalog))
	for _, item := range catalog {
		variants[item.TryAtHomeVariant] = item
		products[item.ProductID] = true
	}
	eligibleLines := make([]models.TryAtHomeLine, 0, len(lines))
	for _, line := range lines {
		if products[line.ProductID] {
			eligibleLines = append(eligibleLines, line)
		}
	}

	old, err := s.Repo.Draft(ctx, uid, input.ID)
	if err != nil {
		return input, err
	}
	if old.ID != input.ID || old.Version != input.Version || old.OrderID != "" {
		return input, repository.ErrTryAtHomeConflict
	}
	oldPrices := make(map[models.TryAtHomeVariant]int64, len(old.Items))
	for _, item := range old.Items {
		oldPrices[item.Variant] = item.PricePaise
	}
	selections := make([]models.TryAtHomeSelection, len(input.Items))
	for i := range input.Items {
		item := &input.Items[i]
		item.Variant.Colour = strings.ToLower(strings.TrimSpace(item.Variant.Colour))
		variant, ok := variants[item.Variant]
		if !ok || variant.Available < 1 {
			return input, repository.ErrTryAtHomeUnavailable
		}
		item.PricePaise = variant.PricePaise
		if oldPrice, exists := oldPrices[item.Variant]; exists {
			item.PricePaise = oldPrice
		}
		selections[i] = item.TryAtHomeSelection
	}
	if err := models.ValidateTryAtHomeSelections(eligibleLines, selections); err != nil {
		return input, fmt.Errorf("%w %s", repository.ErrTryAtHomeConflict, err)
	}
	input.UID = uid
	return s.Repo.SaveDraft(ctx, input)
}

func (s *orderService) SetTryAtHome(tryAtHome *TryAtHomeService) { s.tryAtHome = tryAtHome }

func (s *orderService) prepareTryAtHome(req *models.OrderCreateRequest) (*models.TryAtHomeDraft, error) {
	ctx := context.Background()
	if s.tryAtHome == nil {
		return nil, repository.ErrTryAtHomeDisabled
	}
	draft, err := s.tryAtHome.Repo.Draft(ctx, req.UserID, req.TryAtHomeDraftID)
	if err != nil {
		return nil, err
	}
	if draft.Version != req.TryAtHomeDraftVersion {
		return nil, repository.ErrTryAtHomeConflict
	}
	if draft.OrderID != "" {
		return &draft, nil
	}
	settings, err := s.tryAtHome.Settings(ctx)
	if err != nil {
		return nil, err
	}
	if !settings.Enabled || s.configSvc == nil {
		return nil, repository.ErrTryAtHomeDisabled
	}
	if len(draft.Items) == 0 || len(draft.Items) > settings.MaxItems || draft.Terms != models.TryAtHomeTerms {
		return nil, repository.ErrTryAtHomeConflict
	}
	if req.CheckoutType != "delivery" && req.CheckoutType != "hyderabad_instant" || req.PaymentMethod != "online" {
		return nil, errors.New("Try at Home requires online payment and home delivery")
	}
	eligible, err := s.tryAtHome.Delivery.Eligible(ctx, TryAtHomeAddress{
		AddressLine: req.ShippingAddress, City: req.ShippingCity, State: req.ShippingState, ZIPCode: req.ShippingZIPCode,
	})
	if err != nil {
		return nil, err
	}
	if !eligible {
		return nil, errors.New(TryAtHomeIneligibleMessage)
	}
	return &draft, nil
}

func (s *orderService) resumeTryAtHomeOrder(orderID string) (*models.Order, string, string, error) {
	order, err := s.orderRepo.GetOrder(orderID)
	if err != nil {
		return nil, "", "", err
	}
	createdAt, err := time.Parse(time.RFC3339, order.CreatedAt)
	if err != nil {
		return nil, "", "", err
	}
	if order.Status != "pending" || time.Since(createdAt) >= models.TryAtHomeHold {
		return order, "", "existing", nil
	}

	providerID := order.RazorpayOrderID
	if providerID == "" {
		providerID, err = createTryAtHomeRazorpayOrder(int64(math.Round(order.TotalAmount*100)), orderID)
		if err != nil {
			return nil, "", "", err
		}
		if err := s.tryAtHome.Repo.AttachOrderPayment(context.Background(), orderID, providerID); err != nil {
			return nil, "", "", err
		}
		order.RazorpayOrderID = providerID
	}
	return order, providerID, "razorpay", nil
}

func createTryAtHomeRazorpayOrder(amountPaise int64, receipt string) (string, error) {
	providerID, err := createRazorpayOrder(float64(amountPaise)/100, receipt, os.Getenv("RAZORPAY_KEY_ID"), os.Getenv("RAZORPAY_KEY_SECRET"))
	if err == nil {
		return providerID, nil
	}
	var orders struct {
		Items []struct {
			ID       string `json:"id"`
			Receipt  string `json:"receipt"`
			Amount   int64  `json:"amount"`
			Currency string `json:"currency"`
		} `json:"items"`
	}
	if err := fetchRazorpay("orders?receipt="+url.QueryEscape(receipt), &orders); err == nil && len(orders.Items) == 1 {
		order := orders.Items[0]
		if strings.HasPrefix(order.ID, "order_") && order.Receipt == receipt && order.Amount == amountPaise && order.Currency == "INR" {
			return order.ID, nil
		}
	}
	return "", ErrPaymentNeedsConfirmation
}

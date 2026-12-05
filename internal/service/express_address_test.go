package service

import (
	"errors"
	"strings"
	"testing"
	"time"

	"ethnictouch/internal/config"
	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
)

type expressOrderRepoStub struct {
	*mockOrderRepoForCheckoutFlows
}

func (e *expressOrderRepoStub) GetOrderDetails(*models.Order) error { return nil }

type expressAddressStoreMock struct {
	repo          *mockOrderRepoForCheckoutFlows
	reminderTasks []repository.AddressReminderTask
}

func (m *expressAddressStoreMock) UpdateOrderShippingAddress(orderID, shippingName, shippingPhone, shippingAddress, shippingCity, shippingState string) error {
	o, ok := m.repo.orders[orderID]
	if !ok {
		return errors.New("order not found")
	}
	o.ShippingName = shippingName
	o.ShippingPhone = shippingPhone
	o.ShippingAddress = shippingAddress
	o.ShippingCity = shippingCity
	o.ShippingState = shippingState
	return nil
}

func (m *expressAddressStoreMock) ClaimOrdersNeedingAddressReminder(limit int, firstCutoff, secondCutoff time.Time) ([]repository.AddressReminderTask, error) {
	var due []repository.AddressReminderTask
	for _, task := range m.reminderTasks {
		if strings.TrimSpace(task.Order.ShippingAddress) == "" {
			due = append(due, task)
		}
	}
	m.reminderTasks = nil
	return due, nil
}

type spyReminderEmailer struct {
	sent []repository.AddressReminderTask
}

func (s *spyReminderEmailer) SendAddressReminder(order *models.Order, reminderNum int) error {
	s.sent = append(s.sent, repository.AddressReminderTask{Order: *order, ReminderNumber: reminderNum})
	return nil
}

func TestExpressPincodeFirstCheckoutAndPostPaymentAddressUpdate(t *testing.T) {
	repo := &expressOrderRepoStub{&mockOrderRepoForCheckoutFlows{orders: make(map[string]*models.Order)}}
	store := &expressAddressStoreMock{repo: repo.mockOrderRepoForCheckoutFlows}
	svc := NewOrderService(
		repo,
		nil,
		&mockProductRepoForCheckoutFlows{},
		&mockConfigServiceForCheckout{},
		NewDelhiveryService("dummy", "", "mock"),
	)
	svc.SetAddressStore(store)
	svc.createPaymentOrder = func(float64, string) (string, error) { return "order_express_fixture", nil }

	// 1. Create order with only Name + Phone + 6-digit pincode (empty street address, empty city/state)
	req := &models.OrderCreateRequest{
		AttemptID:       "00112233-4455-6677-8899-aabbccddeeff",
		UserID:          "user-express-1",
		CustomerEmail:   "ananya@example.com",
		CheckoutType:    "hyderabad_instant",
		PaymentMethod:   "online",
		ShippingName:    "Ananya Rao",
		ShippingPhone:   "9876543210",
		ShippingZIPCode: "500081",
		Items: []struct {
			ProductID string `json:"productId"`
			Quantity  int    `json:"quantity"`
			Size      string `json:"size"`
		}{{ProductID: "p_hyd_101", Quantity: 1, Size: "M"}},
	}

	order, _, _, err := svc.CreateOrder(req)
	if err != nil {
		t.Fatalf("expected express pincode-first CreateOrder to succeed, got %v", err)
	}
	if order.ShippingCity != "Hyderabad" || order.ShippingState != "Telangana" {
		t.Fatalf("expected 500081 to auto-resolve Hyderabad, Telangana, got %q, %q", order.ShippingCity, order.ShippingState)
	}
	if order.ShippingAddress != "" {
		t.Fatalf("expected empty shipping address before post-payment completion, got %q", order.ShippingAddress)
	}
	if order.TotalAmount != 508 {
		t.Fatalf("expected total 449 + 59 shipping = 508, got %.2f", order.TotalAmount)
	}

	// Simulate payment verified
	repo.orders[order.ID].Status = "paid"

	// 2. Enforce Hyderabad/Secunderabad on hyderabad_instant
	if _, err := svc.UpdateOrderShippingAddress(order.ID, &models.OrderAddressUpdateRequest{
		ShippingAddress: "12 MG Road",
		ShippingCity:    "Bengaluru",
		ShippingState:   "Karnataka",
	}); !errors.Is(err, ErrInvalidAddressUpdate) {
		t.Fatalf("expected non-Hyderabad city on instant order to fail with ErrInvalidAddressUpdate, got %v", err)
	}

	// 3. Complete street + landmark post-payment
	updated, err := svc.UpdateOrderShippingAddress(order.ID, &models.OrderAddressUpdateRequest{
		ShippingAddress: "Flat 4B, Lotus Enclave",
		Landmark:        "Opposite Botanical Garden",
		ShippingCity:    "Hyderabad",
		ShippingState:   "Telangana",
	})
	if err != nil {
		t.Fatalf("expected UpdateOrderShippingAddress to succeed, got %v", err)
	}
	if updated.ShippingAddress != "Flat 4B, Lotus Enclave, Landmark: Opposite Botanical Garden" {
		t.Fatalf("unexpected combined address: %q", updated.ShippingAddress)
	}
	if updated.ShippingZIPCode != "500081" {
		t.Fatalf("expected locked pincode 500081, got %q", updated.ShippingZIPCode)
	}

	// 4. Reject edits once shipped
	repo.orders[order.ID].Status = "shipped"
	if _, err := svc.UpdateOrderShippingAddress(order.ID, &models.OrderAddressUpdateRequest{
		ShippingAddress: "Another Street",
		ShippingCity:    "Hyderabad",
		ShippingState:   "Telangana",
	}); !errors.Is(err, ErrOrderNotEditable) {
		t.Fatalf("expected ErrOrderNotEditable for shipped order, got %v", err)
	}

	// 5. Reminder sweep only sends for empty street orders
	store.reminderTasks = []repository.AddressReminderTask{
		{Order: models.Order{ID: "ORD_REM_1", CustomerEmail: "b@example.com", ShippingZIPCode: "500032", ShippingAddress: ""}, ReminderNumber: 1},
		{Order: models.Order{ID: "ORD_REM_DONE", CustomerEmail: "c@example.com", ShippingZIPCode: "500032", ShippingAddress: "Already filled"}, ReminderNumber: 2},
	}
	emailer := &spyReminderEmailer{}
	sent, err := svc.ProcessAddressReminders(emailer)
	if err != nil || sent != 1 || len(emailer.sent) != 1 || emailer.sent[0].Order.ID != "ORD_REM_1" {
		t.Fatalf("expected 1 reminder for ORD_REM_1, got sent=%d err=%v tasks=%+v", sent, err, emailer.sent)
	}
}

func TestPendingAddressConfirmationAndReminderEmails(t *testing.T) {
	order := &models.Order{
		ID:              "ORD_PENDING_ADDR",
		CustomerEmail:   "meera@example.com",
		ShippingName:    "Meera Nair",
		ShippingCity:    "Hyderabad",
		ShippingState:   "Telangana",
		ShippingZIPCode: "500032",
		ShippingPhone:   "9876543210",
		Status:          "paid",
		CheckoutType:    "delivery",
		TotalAmount:     999,
		Items:           []models.OrderItem{{ProductID: "p1", ProductName: "Silk Kurti", Quantity: 1, PriceAtQty: 940, Size: "M"}},
	}

	htmlBody := renderOrderConfirmationHTML(order)
	textBody := renderOrderConfirmationText(order)
	if strings.Contains(htmlBody, ", Hyderabad, Telangana") || strings.Contains(textBody, "\n, Hyderabad") {
		t.Fatalf("expected pending address confirmation without leading comma, got HTML=%q", htmlBody)
	}
	if !strings.Contains(htmlBody, "Complete Delivery Address") || !strings.Contains(htmlBody, "/profile/orders/ORD_PENDING_ADDR") {
		t.Fatalf("expected Complete Delivery Address CTA in confirmation email")
	}

	mailSvc := NewEmailService(&config.Config{})
	if err := mailSvc.SendAddressReminder(order, 1); err != nil {
		t.Fatalf("expected SendAddressReminder mock mode to succeed, got %v", err)
	}
}

func (m *expressAddressStoreMock) FinishAddressReminder(repository.AddressReminderTask, bool) error {
	return nil
}

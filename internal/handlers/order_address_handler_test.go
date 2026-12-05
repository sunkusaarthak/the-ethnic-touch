package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ethnictouch/internal/middleware"
	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
	"ethnictouch/internal/service"
)

type addressHandlerOrderSvcStub struct {
	service.OrderService
	order       *models.Order
	updatedWith *models.OrderAddressUpdateRequest
	updateErr   error
}

func (s *addressHandlerOrderSvcStub) GetOrder(orderID string) (*models.Order, error) {
	if s.order != nil && s.order.ID == orderID {
		copyOrder := *s.order
		return &copyOrder, nil
	}
	return nil, errors.New("not found")
}

func (s *addressHandlerOrderSvcStub) UpdateOrderShippingAddress(orderID string, req *models.OrderAddressUpdateRequest) (*models.Order, error) {
	s.updatedWith = req
	if s.updateErr != nil {
		return nil, s.updateErr
	}
	copyOrder := *s.order
	copyOrder.ShippingAddress = req.ShippingAddress
	copyOrder.ShippingCity = req.ShippingCity
	copyOrder.ShippingState = req.ShippingState
	return &copyOrder, nil
}

type addressProfileSvcStub struct {
	service.ProfileService
	addresses []models.Address
	created   int
}

func (p *addressProfileSvcStub) GetAddresses(string) ([]models.Address, error) {
	return p.addresses, nil
}

func (p *addressProfileSvcStub) CreateAddress(a *models.Address) error {
	p.created++
	p.addresses = append(p.addresses, *a)
	return nil
}

type offerCouponSvcStub struct {
	service.CouponService
	coupons []models.Coupon
}

func (c *offerCouponSvcStub) GetAllCoupons() ([]models.Coupon, error) {
	return c.coupons, nil
}

func mockFirebaseUserTransport(uid, email string) *mockTransport {
	return &mockTransport{roundTripFunc: func(*http.Request) (*http.Response, error) {
		payload := fmt.Sprintf(`{"users":[{"localId":%q,"email":%q,"displayName":"Patron","emailVerified":true}]}`, uid, email)
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(strings.NewReader(payload)),
		}, nil
	}}
}

func TestHandleUpdateOrderAddressOwnershipAndSaveToProfile(t *testing.T) {
	t.Setenv("FIREBASE_API_KEY", "fixture-key")
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()

	order := &models.Order{
		ID:              "ORD_OWNER_1",
		CheckoutUserID:  "uid-owner",
		CustomerEmail:   "owner@example.com",
		CheckoutType:    "delivery",
		Status:          "paid",
		ShippingName:    "Owner",
		ShippingPhone:   "9876543210",
		ShippingZIPCode: "500032",
	}
	svc := &addressHandlerOrderSvcStub{order: order}
	profileSvc := &addressProfileSvcStub{}
	handler := NewOrderHandler(svc, nil, nil, nil)
	handler.SetProfileService(profileSvc)
	protected := middleware.CustomerAuthMiddleware(http.HandlerFunc(handler.HandleUpdateOrderAddress))

	// 1. Another user cannot update this order's address (IDOR protection -> 404)
	http.DefaultTransport = mockFirebaseUserTransport("uid-other", "other@example.com")
	reqOther := httptest.NewRequest(http.MethodPatch, "/api/orders/ORD_OWNER_1/address", strings.NewReader(`{"shippingAddress":"12 Street","shippingCity":"Hyderabad","shippingState":"Telangana"}`))
	reqOther.SetPathValue("id", "ORD_OWNER_1")
	reqOther.Header.Set("Authorization", "Bearer other-token")
	rrOther := httptest.NewRecorder()
	protected.ServeHTTP(rrOther, reqOther)
	if rrOther.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for non-owner, got %d body=%s", rrOther.Code, rrOther.Body.String())
	}

	// 2. Owner succeeds and saves once to profile with Cache-Control: no-store
	http.DefaultTransport = mockFirebaseUserTransport("uid-owner", "owner@example.com")
	reqOwner := httptest.NewRequest(http.MethodPatch, "/api/orders/ORD_OWNER_1/address", strings.NewReader(`{"shippingAddress":"Plot 9, Lotus Enclave","shippingCity":"Hyderabad","shippingState":"Telangana","saveToProfile":true}`))
	reqOwner.SetPathValue("id", "ORD_OWNER_1")
	reqOwner.Header.Set("Authorization", "Bearer owner-token")
	rrOwner := httptest.NewRecorder()
	protected.ServeHTTP(rrOwner, reqOwner)
	if rrOwner.Code != http.StatusOK {
		t.Fatalf("expected 200 for owner, got %d body=%s", rrOwner.Code, rrOwner.Body.String())
	}
	if rrOwner.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", rrOwner.Header().Get("Cache-Control"))
	}
	if profileSvc.created != 1 {
		t.Fatalf("expected 1 saved profile address, got %d", profileSvc.created)
	}

	// Submitting duplicate address does not duplicate in profile
	reqDup := httptest.NewRequest(http.MethodPatch, "/api/orders/ORD_OWNER_1/address", strings.NewReader(`{"shippingAddress":"Plot 9, Lotus Enclave","shippingCity":"Hyderabad","shippingState":"Telangana","saveToProfile":true}`))
	reqDup.SetPathValue("id", "ORD_OWNER_1")
	reqDup.Header.Set("Authorization", "Bearer owner-token")
	rrDup := httptest.NewRecorder()
	protected.ServeHTTP(rrDup, reqDup)
	if profileSvc.created != 1 {
		t.Fatalf("expected duplicate address not to re-insert, got %d", profileSvc.created)
	}
}

func TestHandlePublicOffersExcludesPrivateGiftAndForeignUserCoupons(t *testing.T) {
	t.Setenv("FIREBASE_API_KEY", "fixture-key")
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()
	http.DefaultTransport = mockFirebaseUserTransport("uid-a", "a@example.com")

	ch := NewCouponHandler(&offerCouponSvcStub{
		coupons: []models.Coupon{
			{ID: "cp_welcome", Code: "WELCOME10", Type: "percentage", Value: 10, IsActive: true},
			{ID: "cp_user_a", Code: "MINE15", Type: "percentage", Value: 15, IsActive: true, UserID: "uid-a"},
			{ID: "cp_user_b", Code: "OTHER20", Type: "percentage", Value: 20, IsActive: true, UserID: "uid-b"},
			{ID: models.OrderGiftCouponIDPrefix + "ORD1", Code: "GIFTSECRET", Type: "fixed", Value: 500, IsActive: true, UserID: "uid-a"},
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/coupons/offers", nil)
	req.Header.Set("Authorization", "Bearer a-token")
	rr := httptest.NewRecorder()
	middleware.OptionalCustomerAuth(http.HandlerFunc(ch.HandlePublicOffers)).ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rr.Code)
	}

	var offers []map[string]any
	if err := json.Unmarshal(rr.Body.Bytes(), &offers); err != nil {
		t.Fatalf("unmarshal offers: %v", err)
	}
	if len(offers) != 2 {
		t.Fatalf("expected 2 offers (WELCOME10 + MINE15), got %d: %+v", len(offers), offers)
	}
}

type preorderCollectionRepo struct {
	repository.OrderRepository
	collected bool
}

func (r *preorderCollectionRepo) ConfirmPreorderPickup(_, _, _ string) error {
	if r.collected {
		return fmt.Errorf("repeat scan: %w", repository.ErrAlreadyCollected)
	}
	r.collected = true
	return nil
}

func TestRepeatPreorderPickupReturnsSuccess(t *testing.T) {
	repo := &preorderCollectionRepo{}
	orders := service.NewOrderService(repo, nil, nil, nil, nil)
	handler := NewOrderHandler(orders, nil, nil, nil)
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/admin/preorder/confirm-pickup", strings.NewReader(`{"orderId":"fixture"}`))
		res := httptest.NewRecorder()
		handler.HandleConfirmPreorderPickup(res, req)
		if res.Code != http.StatusOK {
			t.Fatalf("scan %d returned %d: %s", i+1, res.Code, res.Body.String())
		}
	}
}

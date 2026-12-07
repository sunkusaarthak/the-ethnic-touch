package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ethnictouch/internal/middleware"
	"ethnictouch/internal/models"
	"ethnictouch/internal/service"
)

type ownershipOrders struct {
	service.OrderService
	owner string
}

func (s ownershipOrders) GetOrder(string) (*models.Order, error) {
	if s.owner == "storage_failure" {
		return nil, errors.New("database unavailable")
	}
	return &models.Order{ID: "fixture", CheckoutUserID: s.owner, CustomerEmail: "former@example.invalid",
		CheckoutType: "delivery", Status: "paid", CreatedAt: "2026-01-01T10:00:00Z",
		AfterSalesPolicy: models.AfterSalesPolicyVersion}, nil
}
func TestOrderOwnershipUsesVerifiedUID(t *testing.T) {
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()
	for _, tc := range []struct {
		name, owner, identity string
		want                  int
	}{
		{"storage failure", "storage_failure", `{"localId":"original","email":"changed@example.invalid","emailVerified":true}`, 503},
		{"same UID with changed email", "original", `{"localId":"original","email":"changed@example.invalid","emailVerified":true}`, 200},
		{"email reassigned", "original", `{"localId":"new","email":"former@example.invalid","emailVerified":true}`, 404},
		{"unlinked historic order", "", `{"localId":"new","email":"former@example.invalid","emailVerified":true}`, 404},
	} {
		t.Run(tc.name, func(t *testing.T) {
			http.DefaultTransport = &mockTransport{roundTripFunc: func(*http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"users":[` + tc.identity + `]}`))}, nil
			}}
			handler := OrderHandler{svc: ownershipOrders{owner: tc.owner}}
			req := httptest.NewRequest(http.MethodGet, "/api/orders?orderId=fixture", nil)
			req.Header.Set("Authorization", "Bearer fixture")
			w := httptest.NewRecorder()
			middleware.CustomerAuthMiddleware(http.HandlerFunc(handler.HandleGetOrder)).ServeHTTP(w, req)
			if w.Code != tc.want {
				t.Fatalf("got %d want %d", w.Code, tc.want)
			}
			req = httptest.NewRequest(http.MethodGet, "/api/orders/fixture/after-sales", nil)
			req.SetPathValue("id", "fixture")
			req.Header.Set("Authorization", "Bearer fixture")
			w = httptest.NewRecorder()
			middleware.CustomerAuthMiddleware(http.HandlerFunc(handler.AfterSalesEligibility)).ServeHTTP(w, req)
			if w.Code != tc.want || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("after-sales response: got %d want %d, cache control %q", w.Code, tc.want, w.Header().Get("Cache-Control"))
			}
			if tc.want == http.StatusOK {
				var result struct {
					CancellationEligibility string   `json:"cancellationEligibility"`
					AvailableActions        []string `json:"availableActions"`
				}
				if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || result.CancellationEligibility != "eligible" || result.AvailableActions == nil || len(result.AvailableActions) != 0 {
					t.Fatalf("unexpected paid order capabilities: %+v, %v", result, err)
				}
			}
		})
	}
}

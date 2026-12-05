package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ethnictouch/internal/middleware"
)

func TestPaymentResolutionUsesVerifiedAdminAndPayment(t *testing.T) {
	var verified, resolved bool
	handler := PaymentResolution(
		func(orderID, action, refundID string) (string, error) {
			verified = true
			if orderID != "ORD_review" || action != "refund" || refundID != "rfnd_fixture" {
				t.Fatal("unexpected provider verification input")
			}
			return "pay_verified", nil
		},
		func(ctx context.Context, orderID, paymentID, admin, action, refundID string) error {
			resolved = true
			if orderID != "ORD_review" || paymentID != "pay_verified" || admin != "admin@example.invalid" || action != "refund" || refundID != "rfnd_fixture" {
				t.Fatal("unexpected audit input")
			}
			return nil
		},
	)
	req := func(role string) *http.Request {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"orderId":"ORD_review","action":"refund","refundId":"rfnd_fixture","paymentId":"ignored"}`))
		ctx := context.WithValue(r.Context(), middleware.RoleKey, role)
		return r.WithContext(context.WithValue(ctx, middleware.EmailKey, "admin@example.invalid"))
	}
	w := httptest.NewRecorder()
	handler(w, req("employee"))
	if w.Code != http.StatusForbidden || verified || resolved {
		t.Fatalf("employee access was not rejected: %d", w.Code)
	}
	w = httptest.NewRecorder()
	handler(w, req("admin"))
	if w.Code != http.StatusNoContent || !verified || !resolved {
		t.Fatalf("admin resolution failed: %d", w.Code)
	}
}

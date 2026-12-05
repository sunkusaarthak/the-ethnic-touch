package service

import (
	"encoding/json"
	"testing"

	"ethnictouch/internal/models"
)

func TestReviewResolutionRequiresFullVerifiedPaymentOrRefund(t *testing.T) {
	order := &models.Order{RazorpayPaymentID: "pay_test", RazorpayOrderID: "order_test", TotalAmount: 499}
	for _, tc := range []struct {
		name, action, path, providerResult string
		ok                                 bool
	}{
		{"captured payment", "fulfill", "payments/pay_test", `{"id":"pay_test","order_id":"order_test","currency":"INR","amount":49900,"captured":true,"status":"captured"}`, true},
		{"partial refund blocks fulfillment", "fulfill", "payments/pay_test", `{"id":"pay_test","order_id":"order_test","currency":"INR","amount":49900,"captured":true,"status":"captured","amount_refunded":100}`, false},
		{"processed full refund", "refund", "refunds/rfnd_test", `{"id":"rfnd_test","payment_id":"pay_test","currency":"INR","amount":49900,"status":"processed"}`, true},
		{"refund belongs to another payment", "refund", "refunds/rfnd_test", `{"id":"rfnd_test","payment_id":"pay_other","currency":"INR","amount":49900,"status":"processed"}`, false},
		{"pending refund", "refund", "refunds/rfnd_test", `{"id":"rfnd_test","payment_id":"pay_test","currency":"INR","amount":49900,"status":"pending"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			payment, err := verifyPaymentResolution(order, tc.action, "rfnd_test", func(path string, dest any) error {
				if path != tc.path {
					t.Fatalf("provider path %q, want %q", path, tc.path)
				}
				return json.Unmarshal([]byte(tc.providerResult), dest)
			})
			if (err == nil) != tc.ok || tc.ok && payment != "pay_test" {
				t.Fatalf("payment %q, error %v", payment, err)
			}
		})
	}
}

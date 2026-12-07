package service

import (
	"testing"
	"time"

	"ethnictouch/internal/models"
)

func TestAfterSalesEligibility(t *testing.T) {
	effective := time.Date(2026, 12, 1, 0, 0, 0, 0, indiaTime)
	// December 28 is a Monday in India and still Sunday at this instant in UTC.
	delivered := time.Date(2026, 12, 27, 19, 30, 0, 0, time.UTC)
	cutoff := time.Date(2027, 1, 2, 0, 0, 0, 0, indiaTime)
	placed := effective.Format(time.RFC3339)
	delivery := models.Order{CreatedAt: placed, CheckoutType: "delivery", Status: "shipped", DeliveredAt: &delivered, DeliveryTimeSource: "delhivery"}
	for _, tc := range []struct {
		name, cancellation, contact string
		order                       models.Order
		now                         time.Time
		deadline                    bool
	}{
		{"last instant", "closed", "window_open", delivery, cutoff.Add(-time.Nanosecond), true},
		{"midnight", "closed", "window_closed", delivery, cutoff, true},
		{"paid before booking", "eligible", "awaiting_fulfillment", models.Order{CreatedAt: placed, CheckoutType: "delivery", Status: "paid"}, cutoff, false},
		{"booking uncertain", "booking_review", "awaiting_fulfillment", models.Order{CreatedAt: placed, CheckoutType: "delivery", Status: "dispatch_review"}, cutoff, false},
		{"booking accepted", "closed", "awaiting_fulfillment", models.Order{CreatedAt: placed, CheckoutType: "delivery", Status: "paid", TrackingNumber: "12345"}, cutoff, false},
		{"legacy delivered without timestamp", "closed", "fulfillment_time_review", models.Order{CreatedAt: placed, Status: "delivered"}, cutoff, false},
		{"conflicting delivery dates", "closed", "fulfillment_time_review", models.Order{CreatedAt: placed, Status: "delivered", DeliveredAt: &delivered, DeliveryTimeSource: "delhivery", DeliveryTimeConflict: true}, cutoff, false},
		{"pickup collected", "closed", "window_open", models.Order{CreatedAt: placed, CheckoutType: "pickup", Status: "picked_up", PickupCollectedAt: delivered.Format(time.RFC3339)}, cutoff.Add(-time.Second), true},
		{"refunded after delivery", "closed", "closed", models.Order{CreatedAt: placed, Status: "refunded", DeliveredAt: &delivered}, cutoff, false},
		{"cancelled", "cancelled", "closed", models.Order{CreatedAt: placed, Status: "cancelled"}, cutoff, false},
		{"older policy", "policy_unavailable", "policy_unavailable", models.Order{CreatedAt: effective.Add(-time.Second).Format(time.RFC3339), Status: "paid"}, cutoff, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.name != "older policy" {
				tc.order.AfterSalesPolicy = AfterSalesPolicyVersion
			}
			got := EvaluateAfterSales(tc.order, tc.now)
			if len(got.AvailableActions) != 0 {
				t.Fatal(got.AvailableActions)
			}
			if got.Cancellation != tc.cancellation || got.ReturnContact != tc.contact {
				t.Fatalf("got %+v", got)
			}
			if (got.ContactBefore != nil) != tc.deadline || (tc.deadline && !got.ContactBefore.Equal(cutoff)) {
				t.Fatalf("wrong cutoff: %v", got.ContactBefore)
			}
		})
	}
}

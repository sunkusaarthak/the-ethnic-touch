package service

import (
	"strings"
	"time"

	"ethnictouch/internal/models"
)

const AfterSalesPolicyVersion = models.AfterSalesPolicyVersion

var indiaTime = time.FixedZone("IST", 5*60*60+30*60)

type AfterSalesEligibility struct {
	PolicyVersion    string     `json:"policyVersion,omitempty"`
	Cancellation     string     `json:"cancellationEligibility"`
	AvailableActions []string   `json:"availableActions"`
	ReturnContact    string     `json:"returnContact"`
	ContactBefore    *time.Time `json:"contactBefore,omitempty"`
}

// EvaluateAfterSales describes eligibility. Mutation paths must evaluate it
// again using the locked order and their transaction's current time.
func EvaluateAfterSales(order models.Order, now time.Time) AfterSalesEligibility {
	result := AfterSalesEligibility{AvailableActions: []string{}, Cancellation: "policy_unavailable", ReturnContact: "policy_unavailable"}
	placedAt, err := time.Parse(time.RFC3339Nano, order.CreatedAt)
	if order.AfterSalesPolicy != AfterSalesPolicyVersion || err != nil {
		return result
	}
	result.PolicyVersion = AfterSalesPolicyVersion
	result.Cancellation = cancellationEligibility(order)
	switch strings.ToLower(order.Status) {
	case "cancelled", "payment_failed", "refunded":
		result.ReturnContact = "closed"
		return result
	}
	if order.TrackingStatus == "returned" || order.TrackingStatus == "return_in_progress" {
		result.ReturnContact = "closed"
		return result
	}
	result.ReturnContact = "awaiting_fulfillment"

	var fulfilledAt time.Time
	if order.CheckoutType == "pickup" || order.FulfilmentType == models.FulfilmentTypePreorderStorePickup {
		if order.Status != "picked_up" && order.Status != models.PreorderStatusCollected {
			return result
		}
		fulfilledAt, _ = time.Parse(time.RFC3339Nano, order.PickupCollectedAt)
	} else {
		if order.DeliveredAt == nil && order.Status != "delivered" && order.TrackingStatus != "delivered" {
			return result
		}
		if order.DeliveredAt != nil && order.DeliveryTimeSource != "" && !order.DeliveryTimeConflict {
			fulfilledAt = *order.DeliveredAt
		}
	}
	if fulfilledAt.Before(placedAt) || fulfilledAt.After(now) {
		result.ReturnContact = "fulfillment_time_review"
		return result
	}

	local := fulfilledAt.In(indiaTime)
	deadline := time.Date(local.Year(), local.Month(), local.Day()+5, 0, 0, 0, 0, indiaTime)
	result.ContactBefore = &deadline
	result.ReturnContact = "window_closed"
	if now.Before(deadline) {
		result.ReturnContact = "window_open"
	}
	return result
}

func cancellationEligibility(order models.Order) string {
	status := strings.ToLower(order.Status)
	if order.DeliveredAt != nil || order.TrackingStatus == "delivered" || order.TrackingStatus == "returned" {
		return "closed"
	}
	switch status {
	case "cancelled":
		return "cancelled"
	case "dispatching", "dispatch_review":
		return "booking_review"
	case "shipped", "delivered", "dispatched_instant", "picked_up", "collected", "refunded", "payment_failed":
		return "closed"
	}
	if order.CheckoutType == "delivery" || order.CheckoutType == "hyderabad_instant" ||
		order.FulfilmentType == models.FulfilmentTypePreorderHomeDelivery {
		tracking := strings.TrimSpace(order.TrackingNumber)
		if tracking != "" && tracking != "Pending checkout / paid dispatch" {
			return "closed"
		}
	} else if order.CheckoutType != "pickup" && order.FulfilmentType != models.FulfilmentTypePreorderStorePickup {
		return "closed"
	}
	if order.DispatchStartedAt != nil {
		return "booking_review"
	}
	switch status {
	case "pending", "pending_payment", "paid", "awaiting_pickup", "ready_for_pickup", "preorder_production", "preorder_quality_check":
		return "eligible"
	default:
		return "closed"
	}
}

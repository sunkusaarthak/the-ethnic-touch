package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"ethnictouch/internal/middleware"
	"ethnictouch/internal/repository"
	"ethnictouch/internal/service"
)

func PaymentResolution(
	verify func(orderID, action, refundID string) (string, error),
	resolve func(ctx context.Context, orderID, paymentID, adminEmail, action, refundID string) error,
) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		role, _ := r.Context().Value(middleware.RoleKey).(string)
		admin, _ := r.Context().Value(middleware.EmailKey).(string)
		if role != "admin" || admin == "" {
			writeOrderError(w, http.StatusForbidden, "Administrator access required")
			return
		}
		var req struct {
			OrderID  string `json:"orderId"`
			Action   string `json:"action"`
			RefundID string `json:"refundId"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil ||
			strings.TrimSpace(req.OrderID) == "" || len(req.OrderID) > 100 ||
			(req.Action != "fulfill" && req.Action != "refund") {
			writeOrderError(w, http.StatusBadRequest, "Invalid payment resolution")
			return
		}
		req.RefundID = strings.TrimSpace(req.RefundID)
		if req.Action == "fulfill" {
			req.RefundID = ""
		}
		paymentID, err := verify(req.OrderID, req.Action, req.RefundID)
		if err != nil {
			if errors.Is(err, service.ErrPaymentNeedsConfirmation) {
				writeOrderError(w, http.StatusServiceUnavailable, "Razorpay verification is temporarily unavailable")
				return
			}
			writeOrderError(w, http.StatusConflict, "Confirm the payment or full refund in Razorpay and check that this order is still under review")
			return
		}
		if err := resolve(r.Context(), req.OrderID, paymentID, admin, req.Action, req.RefundID); err != nil {
			slog.Warn("Could not resolve payment review", "order_id", req.OrderID, "error", err)
			message := "The order could not be resolved. Check stock and coupon availability, then refresh the order."
			if errors.Is(err, repository.ErrPaymentReviewConflict) {
				message = "This order is no longer awaiting payment review"
			}
			writeOrderError(w, http.StatusConflict, message)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

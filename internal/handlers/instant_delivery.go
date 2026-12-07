package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"ethnictouch/internal/middleware"
	"ethnictouch/internal/repository"
)

func ConfirmInstantDelivery(confirm func(context.Context, string, string, time.Time) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, _ := r.Context().Value(middleware.EmailKey).(string)
		if actor == "" {
			writeOrderError(w, http.StatusForbidden, "Staff identity required")
			return
		}
		var body struct {
			DeliveredAt time.Time `json:"deliveredAt"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil || body.DeliveredAt.IsZero() || body.DeliveredAt.After(time.Now()) {
			writeOrderError(w, http.StatusBadRequest, "A valid delivery time is required")
			return
		}
		err := confirm(r.Context(), r.PathValue("id"), actor, body.DeliveredAt)
		if errors.Is(err, repository.ErrInvalidShipmentTransition) {
			writeOrderError(w, http.StatusConflict, "Delivery cannot be confirmed for this order or time")
			return
		}
		if err != nil {
			writeOrderError(w, http.StatusServiceUnavailable, "Could not record delivery")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

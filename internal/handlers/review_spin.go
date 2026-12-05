package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"ethnictouch/internal/middleware"
	"ethnictouch/internal/repository"
)

type ReviewSpinHandler struct {
	Store repository.ReviewSpinStore
}

func (h ReviewSpinHandler) HandleBacklog(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	identity := middleware.CustomerFromContext(r.Context())
	if identity.UID == "" {
		writeOrderError(w, http.StatusUnauthorized, "Authentication required")
		return
	}
	items, err := h.Store.ListPendingBacklog(r.Context(), identity.UID)
	if err != nil {
		writeOrderError(w, http.StatusInternalServerError, "Could not load pending ratings")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"pendingCount": len(items),
		"items":        items,
	})
}

func (h ReviewSpinHandler) HandleSubmitOrderReview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	identity := middleware.CustomerFromContext(r.Context())
	if identity.UID == "" || !identity.EmailVerified || identity.Email == "" {
		writeOrderError(w, http.StatusForbidden, "Verify your email before submitting a rating")
		return
	}
	orderID := strings.TrimSpace(r.PathValue("id"))
	if orderID == "" {
		writeOrderError(w, http.StatusBadRequest, "Order ID is required")
		return
	}

	var req struct {
		ProductID string `json:"productId"`
		Rating    int    `json:"rating"`
		Comment   string `json:"comment"`
		Fit       string `json:"fit"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		writeOrderError(w, http.StatusBadRequest, "Invalid rating payload")
		return
	}
	req.ProductID = strings.TrimSpace(req.ProductID)
	req.Comment = strings.TrimSpace(req.Comment)
	if req.ProductID == "" {
		writeOrderError(w, http.StatusBadRequest, "Please select a product to rate")
		return
	}
	if req.Rating < 1 || req.Rating > 5 {
		writeOrderError(w, http.StatusBadRequest, "Rating must be between 1 and 5 stars")
		return
	}
	if len([]rune(req.Comment)) > 1000 {
		writeOrderError(w, http.StatusBadRequest, "Review must be at most 1000 characters")
		return
	}
	switch req.Fit {
	case "", "small", "true", "large":
	default:
		writeOrderError(w, http.StatusBadRequest, "Invalid fit feedback")
		return
	}

	displayName := strings.TrimSpace(identity.DisplayName)
	if name := []rune(displayName); len(name) > 80 {
		displayName = string(name[:80])
	}

	review, availableSpins, err := h.Store.CompleteOrderReviewAndAwardSpin(
		r.Context(),
		identity.UID,
		identity.Email,
		displayName,
		orderID,
		req.ProductID,
		req.Rating,
		req.Comment,
		req.Fit,
	)
	if err != nil {
		switch {
		case errors.Is(err, sql.ErrNoRows):
			writeOrderError(w, http.StatusNotFound, "Order not found for your account")
		case errors.Is(err, repository.ErrReviewSpinAlreadyClaimed):
			writeOrderError(w, http.StatusConflict, err.Error())
		case errors.Is(err, repository.ErrReviewOrderProduct), errors.Is(err, repository.ErrReviewOrderUnconfirmed):
			writeOrderError(w, http.StatusBadRequest, err.Error())
		default:
			writeOrderError(w, http.StatusInternalServerError, "Could not save your rating. Please try again.")
		}
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(map[string]any{
		"review": map[string]any{
			"id":               review.ID,
			"productId":        review.ProductID,
			"userName":         review.UserName,
			"rating":           review.Rating,
			"comment":          review.Comment,
			"createdAt":        review.CreatedAt,
			"fit":              review.Fit,
			"verifiedPurchase": review.VerifiedPurchase,
		},
		"spinAwarded":    true,
		"availableSpins": availableSpins,
	})
}

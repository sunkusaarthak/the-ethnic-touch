package handlers

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"time"

	"ethnictouch/internal/middleware"
	"ethnictouch/internal/repository"
)

var dropSlug = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

type Shopping struct {
	Store         repository.ShoppingAlerts
	AlertsEnabled bool
}

func (h Shopping) Alerts(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	if r.Method == http.MethodGet {
		json.NewEncoder(w).Encode(map[string]bool{"enabled": h.AlertsEnabled})
		return
	}
	identity := middleware.CustomerFromContext(r.Context())
	address, err := mail.ParseAddress(identity.Email)
	if identity.UID == "" || !identity.EmailVerified || err != nil || address.Address != identity.Email {
		writeOrderError(w, http.StatusForbidden, "Sign in with a verified email to manage alerts")
		return
	}
	var req struct {
		ProductID string `json:"productId"`
		Size      string `json:"size"`
		Drop      string `json:"drop"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil ||
		len(req.ProductID) > 100 || len(req.Size) > 24 || len(req.Drop) > 80 ||
		!((req.ProductID != "" && req.Size != "" && req.Drop == "") ||
			(req.ProductID == "" && req.Size == "" && dropSlug.MatchString(req.Drop))) {
		writeOrderError(w, http.StatusBadRequest, "Invalid shopping alert")
		return
	}
	if r.Method == http.MethodDelete {
		if err := h.Store.Cancel(r.Context(), identity.UID, req.ProductID, req.Size, req.Drop); err != nil {
			writeOrderError(w, http.StatusServiceUnavailable, "Could not cancel alert")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !h.AlertsEnabled {
		writeOrderError(w, http.StatusServiceUnavailable, "Shopping alerts are paused")
		return
	}
	saved, err := h.Store.Subscribe(r.Context(), rand.Text(), identity.UID, identity.Email, req.ProductID, req.Size, req.Drop)
	if err != nil {
		writeOrderError(w, http.StatusServiceUnavailable, "Could not save alert")
		return
	}
	if !saved {
		writeOrderError(w, http.StatusConflict, "This alert is no longer available")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h Shopping) Drops(admin bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPut && admin {
			var drop repository.ShoppingDrop
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 12<<10)).Decode(&drop); err != nil {
				writeOrderError(w, http.StatusBadRequest, "Invalid drop")
				return
			}
			drop.Title = strings.TrimSpace(drop.Title)
			if len(drop.Slug) > 80 || !dropSlug.MatchString(drop.Slug) || drop.Title == "" || len([]rune(drop.Title)) > 80 ||
				drop.StartsAt.IsZero() || !drop.EndsAt.After(drop.StartsAt) || len(drop.ProductIDs) == 0 || len(drop.ProductIDs) > 24 {
				writeOrderError(w, http.StatusBadRequest, "Enter a slug, title, valid dates and 1 to 24 products")
				return
			}
			seen := map[string]bool{}
			for _, id := range drop.ProductIDs {
				if id == "" || len(id) > 100 || seen[id] {
					writeOrderError(w, http.StatusBadRequest, "Enter unique product IDs")
					return
				}
				seen[id] = true
			}
			if err := h.Store.SaveDrop(r.Context(), drop); errors.Is(err, sql.ErrNoRows) {
				writeOrderError(w, http.StatusBadRequest, "One or more catalog products do not exist")
				return
			} else if err != nil {
				writeOrderError(w, http.StatusServiceUnavailable, "Could not save drop")
				return
			}
			json.NewEncoder(w).Encode(map[string]bool{"saved": true})
			return
		}
		if slug := r.PathValue("slug"); slug != "" {
			drop, err := h.Store.GetDrop(r.Context(), slug)
			if errors.Is(err, sql.ErrNoRows) {
				writeOrderError(w, http.StatusNotFound, "Drop not found")
				return
			}
			if err != nil {
				writeOrderError(w, http.StatusServiceUnavailable, "Could not load drop")
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"drop": drop, "now": time.Now().UTC()})
			return
		}
		drops, err := h.Store.ListDrops(r.Context(), !admin)
		if err != nil {
			writeOrderError(w, http.StatusServiceUnavailable, "Could not load drops")
			return
		}
		json.NewEncoder(w).Encode(drops)
	}
}

func (h Shopping) AlertCounts(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	counts, err := h.Store.Counts(r.Context())
	if err != nil {
		writeOrderError(w, http.StatusServiceUnavailable, "Could not load alert counts")
		return
	}
	json.NewEncoder(w).Encode(counts)
}

func (h Shopping) MyAlerts(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	identity := middleware.CustomerFromContext(r.Context())
	if identity.UID == "" {
		writeOrderError(w, http.StatusForbidden, "Sign in to view alerts")
		return
	}
	alerts, err := h.Store.ForCustomer(r.Context(), identity.UID)
	if err != nil {
		writeOrderError(w, http.StatusServiceUnavailable, "Could not load your alerts")
		return
	}
	json.NewEncoder(w).Encode(alerts)
}

func (h Shopping) PromotionalEmail(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	identity := middleware.CustomerFromContext(r.Context())
	if identity.UID == "" {
		writeOrderError(w, http.StatusForbidden, "Sign in to manage email preferences")
		return
	}
	if r.Method == http.MethodGet {
		enabled, err := h.Store.WantsPromotionalEmail(r.Context(), identity.UID, identity.Email)
		if err != nil {
			writeOrderError(w, http.StatusServiceUnavailable, "Could not load email preferences")
			return
		}
		json.NewEncoder(w).Encode(map[string]bool{"enabled": enabled && identity.EmailVerified})
		return
	}
	var request struct {
		Enabled *bool `json:"enabled"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&request); err != nil || request.Enabled == nil {
		writeOrderError(w, http.StatusBadRequest, "Choose an email preference")
		return
	}
	if *request.Enabled {
		address, err := mail.ParseAddress(identity.Email)
		if !identity.EmailVerified || err != nil || address.Address != identity.Email {
			writeOrderError(w, http.StatusForbidden, "Verify your email before subscribing")
			return
		}
	}
	if err := h.Store.SetPromotionalEmail(r.Context(), identity.UID, identity.Email, *request.Enabled); err != nil {
		writeOrderError(w, http.StatusServiceUnavailable, "Could not save email preferences")
		return
	}
	json.NewEncoder(w).Encode(map[string]bool{"enabled": *request.Enabled})
}

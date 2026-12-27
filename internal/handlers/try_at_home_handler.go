package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"

	"ethnictouch/internal/middleware"
	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
	"ethnictouch/internal/service"
)

type TryAtHomeHandler struct{ Service *service.TryAtHomeService }

func (h TryAtHomeHandler) Customer(w http.ResponseWriter, r *http.Request) {
	identity := middleware.CustomerFromContext(r.Context())
	if !identity.EmailVerified || identity.UID == "" {
		writeOrderError(w, http.StatusForbidden, "Verify your email to use Try at Home.")
		return
	}
	ctx := r.Context()
	uid := identity.UID
	switch r.PathValue("action") {
	case "summary":
		if r.Method == http.MethodGet {
			settings, err := h.Service.Settings(ctx)
			if err != nil {
				tryAtHomeResponse(w, nil, err)
				return
			}
			summary, err := h.Service.Repo.Summary(ctx, uid, service.TryAtHomeAllowedAreasDisplay, service.TryAtHomeRadiusKM, settings.Enabled)
			tryAtHomeResponse(w, summary, err)
			return
		}
	case "validate":
		if r.Method == http.MethodPost {
			settings, err := h.Service.Repo.Settings(ctx)
			if err != nil {
				tryAtHomeResponse(w, nil, err)
				return
			}
			var input struct {
				Items     []models.TryAtHomeCartItemInput `json:"items"`
				Address   *service.TryAtHomeAddress       `json:"address,omitempty"`
				Phone     string                          `json:"phone,omitempty"`
				Latitude  *float64                        `json:"latitude,omitempty"`
				Longitude *float64                        `json:"longitude,omitempty"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			tickets, err := h.Service.Repo.AvailableTicketCount(ctx, uid)
			if err != nil {
				tryAtHomeResponse(w, nil, err)
				return
			}
			result := models.TryAtHomeValidationResult{
				Valid:            settings.Enabled,
				AvailableTickets: tickets,
				MaxPerTicket:     models.TryAtHomeMaxPerTicket,
				Checks:           []models.TryAtHomeValidationCheck{},
			}
			if !settings.Enabled {
				result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
					Key:     "enabled",
					Label:   "Try at Home status",
					OK:      false,
					Message: "Try at Home is currently paused by the store.",
				})
			}
			// 1. Email check (already verified by guard above)
			result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
				Key:     "email",
				Label:   "Email verified",
				OK:      true,
				Message: identity.Email,
			})
			// 2. Ticket balance check
			ticketOK := tickets >= 1
			ticketMsg := "1 Try-on ticket will be used (₹0 booking fee)."
			if !ticketOK {
				ticketMsg = "Order kurtis for more try-ons! Place any paid order to earn 1 ticket (valid 1 month)."
				result.Valid = false
			}
			result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
				Key:     "ticket",
				Label:   "Try-on ticket available",
				OK:      ticketOK,
				Message: ticketMsg,
			})
			// 3. Cart item selection & live stock check
			_, totalUnits, itemErr := h.Service.Repo.ValidateStandaloneItems(ctx, input.Items)
			result.SelectedUnits = totalUnits
			itemOK := itemErr == nil
			itemMsg := "Selected kurtis are eligible and in stock."
			if itemErr != nil {
				itemMsg = itemErr.Error()
				result.Valid = false
			}
			result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
				Key:     "items",
				Label:   "Selected kurtis (1–2 units)",
				OK:      itemOK,
				Message: itemMsg,
			})
			// 4. Address or current GPS location eligibility check.
			// Always prefer verified GPS coordinates when provided (even if a saved address is selected),
			// because they compute the exact distance from Kajaguda Lake without requiring external geocoding.
			hasAddress := input.Address != nil && strings.TrimSpace(input.Address.AddressLine) != ""
			hasCoords := input.Latitude != nil && input.Longitude != nil
			if hasCoords {
				elig, coordErr := h.Service.Delivery.CheckCoordinates(*input.Latitude, *input.Longitude)
				if coordErr != nil {
					result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
						Key:     "address",
						Label:   "Delivery location (GPS)",
						OK:      false,
						Message: coordErr.Error(),
					})
					result.Valid = false
				} else if elig.Eligible {
					result.MatchedBy = elig.MatchedBy
					msg := fmt.Sprintf("Your pinned location is %.2f km from Kajaguda Lake — ready for Try at Home!", elig.DistanceKM)
					result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
						Key:     "address",
						Label:   "Delivery location (GPS)",
						OK:      true,
						Message: msg,
					})
				} else if hasAddress {
					// Pinned GPS is outside 10 km; check if the saved address matches one of the 7 allowed areas.
					addrElig, addrErr := h.Service.Delivery.Check(ctx, *input.Address)
					if addrErr == nil && addrElig.Eligible {
						result.MatchedBy = addrElig.MatchedBy
						msg := "Eligible for Try at Home delivery."
						if strings.HasPrefix(addrElig.MatchedBy, "locality:") {
							msg = "Eligible area: " + strings.TrimPrefix(addrElig.MatchedBy, "locality:") + "."
						}
						result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
							Key:     "address",
							Label:   "Delivery area (10 km / 7 areas)",
							OK:      true,
							Message: msg,
						})
					} else {
						result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
							Key:     "address",
							Label:   "Delivery location (10 km)",
							OK:      false,
							Message: fmt.Sprintf("Your pinned location is %.2f km from Kajaguda Lake (limit is 10 km).", elig.DistanceKM),
						})
						result.Valid = false
					}
				} else {
					result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
						Key:     "address",
						Label:   "Delivery location (10 km)",
						OK:      false,
						Message: fmt.Sprintf("Your pinned location is %.2f km from Kajaguda Lake (limit is 10 km).", elig.DistanceKM),
					})
					result.Valid = false
				}
			} else if hasAddress {
				elig, addrErr := h.Service.Delivery.Check(ctx, *input.Address)
				if addrErr != nil {
					msg := addrErr.Error()
					if errors.Is(addrErr, service.ErrTryAtHomeLocationLookup) {
						msg = "Click \"Pin Location\" above to share your current location and verify Try at Home eligibility."
					}
					result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
						Key:     "address",
						Label:   "Delivery area (10 km / 7 areas)",
						OK:      false,
						Message: msg,
					})
					result.Valid = false
				} else if !elig.Eligible {
					result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
						Key:     "address",
						Label:   "Delivery area (10 km / 7 areas)",
						OK:      false,
						Message: elig.Reason,
					})
					result.Valid = false
				} else {
					msg := "Eligible for Try at Home delivery."
					if strings.HasPrefix(elig.MatchedBy, "locality:") {
						msg = "Eligible area: " + strings.TrimPrefix(elig.MatchedBy, "locality:") + "."
					} else if elig.DistanceKM > 0 {
						msg = "Within 10 km of Kajaguda Lake."
					}
					result.MatchedBy = elig.MatchedBy
					result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
						Key:     "address",
						Label:   "Delivery area (10 km / 7 areas)",
						OK:      true,
						Message: msg,
					})
				}
			} else {
				result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
					Key:     "address",
					Label:   "Delivery area (10 km / 7 areas)",
					OK:      false,
					Message: "Share your location or select a saved address to verify eligibility.",
				})
				result.Valid = false
			}
			// 5. Mandatory phone check (rider must be able to call the customer)
			phoneDigits := digitsOnly(input.Phone)
			phoneOK := len(phoneDigits) >= 10 && len(phoneDigits) <= 15
			phoneMsg := "Rider contact number provided."
			if !phoneOK {
				phoneMsg = "Enter a valid 10-digit phone number so our rider can reach you."
				result.Valid = false
			}
			result.Checks = append(result.Checks, models.TryAtHomeValidationCheck{
				Key:     "phone",
				Label:   "Contact phone number",
				OK:      phoneOK,
				Message: phoneMsg,
			})
			tryAtHomeResponse(w, result, nil)
			return
		}
	case "book":
		if r.Method == http.MethodPost {
			settings, err := h.Service.Repo.Settings(ctx)
			if err != nil {
				tryAtHomeResponse(w, nil, err)
				return
			}
			if !settings.Enabled {
				tryAtHomeResponse(w, nil, repository.ErrTryAtHomeDisabled)
				return
			}
			var input struct {
				Items   []models.TryAtHomeCartItemInput `json:"items"`
				Address models.TryAtHomeAddressInput    `json:"address"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			phoneDigits := digitsOnly(input.Address.Phone)
			if len(phoneDigits) < 10 || len(phoneDigits) > 15 {
				writeOrderError(w, http.StatusBadRequest, "A valid 10-digit phone number is required so our rider can reach you.")
				return
			}
			resolved, _, err := h.Service.Repo.ValidateStandaloneItems(ctx, input.Items)
			if err != nil {
				writeOrderError(w, http.StatusBadRequest, err.Error())
				return
			}
			hasCoords := input.Address.Latitude != nil && input.Address.Longitude != nil
			hasAddress := strings.TrimSpace(input.Address.AddressLine) != ""
			if hasAddress {
				elig, err := h.Service.Delivery.Check(ctx, service.TryAtHomeAddress{
					AddressLine: input.Address.AddressLine,
					City:        input.Address.City,
					State:       input.Address.State,
					ZIPCode:     input.Address.ZIPCode,
				})
				if err != nil {
					// If geocoding failed or is unconfigured, allow fallback ONLY if verified GPS coords were attached.
					if hasCoords {
						coordElig, coordErr := h.Service.Delivery.CheckCoordinates(*input.Address.Latitude, *input.Address.Longitude)
						if coordErr != nil {
							tryAtHomeResponse(w, nil, coordErr)
							return
						}
						if !coordElig.Eligible {
							writeOrderError(w, http.StatusConflict, coordElig.Reason)
							return
						}
					} else {
						tryAtHomeResponse(w, nil, err)
						return
					}
				} else if !elig.Eligible {
					if hasCoords {
						coordElig, coordErr := h.Service.Delivery.CheckCoordinates(*input.Address.Latitude, *input.Address.Longitude)
						if coordErr != nil || !coordElig.Eligible {
							writeOrderError(w, http.StatusConflict, elig.Reason)
							return
						}
					} else {
						writeOrderError(w, http.StatusConflict, elig.Reason)
						return
					}
				} else if !hasCoords && elig.Latitude != nil && elig.Longitude != nil {
					// Persist geocoded coordinates automatically so admin route planner gets a pin.
					input.Address.Latitude = elig.Latitude
					input.Address.Longitude = elig.Longitude
				}
			} else if hasCoords {
				elig, err := h.Service.Delivery.CheckCoordinates(*input.Address.Latitude, *input.Address.Longitude)
				if err != nil {
					tryAtHomeResponse(w, nil, err)
					return
				}
				if !elig.Eligible {
					writeOrderError(w, http.StatusConflict, elig.Reason)
					return
				}
			} else {
				writeOrderError(w, http.StatusBadRequest, "Share your GPS location or select a saved delivery address.")
				return
			}
			reqView, err := h.Service.Repo.BookStandalone(ctx, uid, identity.Email, input.Address, resolved)
			if errors.Is(err, repository.ErrTryOnNoTickets) {
				writeOrderError(w, http.StatusConflict, err.Error())
				return
			}
			if err == nil && h.Service.Email != nil && h.Service.Email.IsConfigured() {
				go func(booking models.TryAtHomeRequestView) {
					if sendErr := service.SendTryAtHomeBookingConfirmation(h.Service.Email, h.Service.FrontendURL, booking); sendErr != nil {
						slog.Warn("Could not send Try at Home booking confirmation email", "checkout_id", booking.ID, "error", sendErr)
					}
				}(reqView)
			}
			tryAtHomeResponse(w, reqView, err)
			return
		}
	case "requests":
		if r.Method == http.MethodGet {
			requests, err := h.Service.Repo.ListRequests(ctx, uid)
			tryAtHomeResponse(w, requests, err)
			return
		}
	case "cancel":
		if r.Method == http.MethodPost {
			var input struct {
				CheckoutID string `json:"checkoutId"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			if strings.TrimSpace(input.CheckoutID) == "" {
				writeOrderError(w, http.StatusBadRequest, "Booking ID is required.")
				return
			}
			refunded, err := h.Service.Repo.CancelStandalone(ctx, uid, input.CheckoutID, uid)
			tryAtHomeResponse(w, map[string]any{"ok": err == nil, "ticketRefunded": refunded}, err)
			return
		}
	case "confirm-preview":
		if r.Method == http.MethodPost {
			var input struct {
				ItemIDs []int64 `json:"itemIds"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			preview, err := h.Service.Repo.ConfirmPreview(ctx, uid, input.ItemIDs, h.Service.ActiveSale())
			tryAtHomeResponse(w, preview, err)
			return
		}
	case "settings":
		if r.Method == http.MethodGet {
			value, err := h.Service.Settings(ctx)
			tryAtHomeResponse(w, value, err)
			return
		}
	case "catalog":
		if r.Method == http.MethodGet {
			settings, err := h.Service.Settings(ctx)
			if err == nil && !settings.Enabled {
				err = repository.ErrTryAtHomeDisabled
			}
			if err != nil {
				tryAtHomeResponse(w, nil, err)
				return
			}
			catalog, err := h.Service.Repo.Catalog(ctx, false)
			tryAtHomeResponse(w, catalog, err)
			return
		}
	case "eligibility":
		if r.Method == http.MethodPost {
			var input struct {
				service.TryAtHomeAddress
				Latitude  *float64 `json:"latitude,omitempty"`
				Longitude *float64 `json:"longitude,omitempty"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			if input.Latitude != nil && input.Longitude != nil {
				elig, err := h.Service.Delivery.CheckCoordinates(*input.Latitude, *input.Longitude)
				tryAtHomeResponse(w, elig, err)
				return
			}
			settings, err := h.Service.Settings(ctx)
			if err != nil || !settings.Enabled {
				if err == nil {
					err = repository.ErrTryAtHomeDisabled
				}
				tryAtHomeResponse(w, nil, err)
				return
			}
			elig, err := h.Service.Delivery.Check(ctx, input.TryAtHomeAddress)
			tryAtHomeResponse(w, elig, err)
			return
		}
	case "checkout":
		if r.Method == http.MethodGet {
			draft, err := h.Service.Repo.Draft(ctx, uid, "")
			tryAtHomeResponse(w, draft, err)
			return
		}
		if r.Method == http.MethodPut {
			var input struct {
				models.TryAtHomeDraft
				Lines []models.TryAtHomeLine `json:"lines"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			draft, err := h.Service.SaveDraft(ctx, uid, input.TryAtHomeDraft, input.Lines)
			tryAtHomeResponse(w, draft, err)
			return
		}
	case "items":
		if r.Method == http.MethodGet {
			id, err := tryAtHomeItemID(r.URL.Query().Get("itemId"), true)
			if err != nil {
				tryAtHomeResponse(w, nil, err)
				return
			}
			items, err := h.Service.Repo.Items(ctx, uid, r.URL.Query().Get("orderId"), id)
			tryAtHomeResponse(w, items, err)
			return
		}
	case "purchase":
		if r.Method == http.MethodPost {
			var input struct {
				ItemID int64 `json:"itemId"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			if input.ItemID < 1 {
				tryAtHomeResponse(w, nil, sql.ErrNoRows)
				return
			}
			payment, err := h.Service.BeginPurchase(ctx, uid, input.ItemID)
			tryAtHomeResponse(w, struct {
				models.TryAtHomePayment
				RazorpayKey string `json:"razorpayKey"`
			}{payment, os.Getenv("RAZORPAY_KEY_ID")}, err)
			return
		}
	case "return":
		if r.Method == http.MethodPost {
			var input struct {
				ItemID int64 `json:"itemId"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			err := h.Service.Repo.RequestReturn(ctx, uid, input.ItemID)
			tryAtHomeResponse(w, map[string]bool{"ok": err == nil}, err)
			return
		}
	case "verify":
		if r.Method == http.MethodPost {
			var input struct {
				models.OrderVerifyRequest
				Receipt string `json:"receipt"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			status, err := h.Service.VerifyPurchase(ctx, uid, input.Receipt, input.OrderVerifyRequest)
			tryAtHomeResponse(w, map[string]string{"status": status}, err)
			return
		}
	case "close-payment":
		if r.Method == http.MethodPost {
			var input struct {
				Receipt string `json:"receipt"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			err := h.Service.ClosePurchase(ctx, uid, input.Receipt)
			tryAtHomeResponse(w, map[string]bool{"ok": err == nil}, err)
			return
		}
	}
	http.NotFound(w, r)
}

func (h TryAtHomeHandler) Admin(w http.ResponseWriter, r *http.Request) {
	actor, _ := r.Context().Value(middleware.EmailKey).(string)
	role, _ := r.Context().Value(middleware.RoleKey).(string)
	if actor == "" || role != "admin" && role != "employee" {
		writeOrderError(w, http.StatusForbidden, "Staff permission required.")
		return
	}
	ctx := r.Context()
	switch r.PathValue("action") {
	case "settings":
		if r.Method == http.MethodGet && role == "admin" {
			value, err := h.Service.Repo.Settings(ctx)
			tryAtHomeResponse(w, value, err)
			return
		}
		if r.Method == http.MethodPut && role == "admin" {
			var settings models.TryAtHomeSettings
			if !decodeTryAtHome(w, r, &settings) {
				return
			}
			if settings.Enabled && !h.Service.Configured() {
				writeOrderError(w, http.StatusConflict, "Configure server-side address verification and Razorpay before enabling Try at Home.")
				return
			}
			err := h.Service.Repo.UpdateSettings(ctx, actor, settings)
			tryAtHomeResponse(w, settings, err)
			return
		}
	case "variants":
		if r.Method == http.MethodGet && role == "admin" {
			value, err := h.Service.Repo.Catalog(ctx, true)
			tryAtHomeResponse(w, value, err)
			return
		}
		if r.Method == http.MethodPut && role == "admin" {
			var change repository.TryAtHomeStockChange
			if !decodeTryAtHome(w, r, &change) {
				return
			}
			change.Colour = strings.ToLower(strings.TrimSpace(change.Colour))
			change.Size = strings.TrimSpace(change.Size)
			err := h.Service.Repo.ChangeStock(ctx, actor, change)
			tryAtHomeResponse(w, map[string]bool{"ok": err == nil}, err)
			return
		}
	case "items":
		if r.Method == http.MethodGet {
			items, err := h.Service.Repo.Items(ctx, "", r.URL.Query().Get("orderId"), 0)
			tryAtHomeResponse(w, items, err)
			return
		}
		if r.Method == http.MethodPost {
			var input struct {
				repository.TryAtHomeAction
				ItemID int64 `json:"itemId"`
			}
			if !decodeTryAtHome(w, r, &input) {
				return
			}
			switch input.Action {
			case "prepare", "dispatch", "handover", "decline":
			default:
				if role != "admin" {
					writeOrderError(w, http.StatusForbidden, "Administrator permission required.")
					return
				}
			}
			if role != "admin" && (input.UnitCostPaise != nil || input.DeliveryCostPaise != nil || input.HandlingCostPaise != nil) {
				writeOrderError(w, http.StatusForbidden, "Administrator permission required.")
				return
			}
			for _, amount := range []*int64{input.UnitCostPaise, input.DeliveryCostPaise, input.HandlingCostPaise} {
				if amount != nil && (*amount < 0 || *amount > 100000000) {
					tryAtHomeResponse(w, nil, repository.ErrTryAtHomeConflict)
					return
				}
			}
			err := h.Service.Repo.Transition(ctx, input.ItemID, actor, input.TryAtHomeAction)
			tryAtHomeResponse(w, map[string]bool{"ok": err == nil}, err)
			return
		}
	case "audit":
		if r.Method == http.MethodGet && role == "admin" {
			entries, err := h.Service.Repo.Audit(ctx, r.URL.Query().Get("orderId"))
			tryAtHomeResponse(w, entries, err)
			return
		}
	case "route":
		if r.Method == http.MethodGet {
			count := 0
			if raw := strings.TrimSpace(r.URL.Query().Get("count")); raw != "" {
				parsed, err := strconv.Atoi(raw)
				if err != nil || parsed < 1 || parsed > 50 {
					writeOrderError(w, http.StatusBadRequest, "Count must be between 1 and 50.")
					return
				}
				count = parsed
			}
			candidates, missing, err := h.Service.Repo.RouteCandidates(ctx)
			if err != nil {
				tryAtHomeResponse(w, nil, err)
				return
			}
			plan := service.OptimizeTryAtHomeRoute(candidates, count)
			plan.MissingCoordinates = missing
			tryAtHomeResponse(w, plan, nil)
			return
		}
	case "reports":
		if r.Method == http.MethodGet && role == "admin" {
			report, err := h.Service.Repo.Report(ctx)
			tryAtHomeResponse(w, report, err)
			return
		}
	}
	http.NotFound(w, r)
}

func digitsOnly(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func decodeTryAtHome(w http.ResponseWriter, r *http.Request, value any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		writeOrderError(w, http.StatusBadRequest, "Invalid Try at Home request.")
		return false
	}
	return true
}

func tryAtHomeItemID(value string, optional bool) (int64, error) {
	if value == "" && optional {
		return 0, nil
	}
	id, err := strconv.ParseInt(value, 10, 64)
	if err != nil || id < 1 {
		return 0, sql.ErrNoRows
	}
	return id, nil
}

func tryAtHomeResponse(w http.ResponseWriter, value any, err error) {
	if err != nil {
		switch {
		case errors.Is(err, sql.ErrNoRows):
			writeOrderError(w, http.StatusNotFound, "Try at Home record unavailable.")
		case errors.Is(err, service.ErrTryAtHomeLocationLookup), errors.Is(err, repository.ErrTryAtHomeDisabled):
			writeOrderError(w, http.StatusServiceUnavailable, err.Error())
		case errors.Is(err, service.ErrPaymentNeedsConfirmation), errors.Is(err, repository.ErrTryAtHomeConflict),
			errors.Is(err, repository.ErrTryAtHomeUnavailable), errors.Is(err, service.ErrTryAtHomeAddressUnverified):
			writeOrderError(w, http.StatusConflict, err.Error())
		default:
			slog.Warn("Try at Home request failed", "error", err)
			writeOrderError(w, http.StatusBadRequest, "Could not complete the Try at Home request.")
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(value)
}

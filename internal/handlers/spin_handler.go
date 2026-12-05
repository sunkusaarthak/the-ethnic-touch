package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"ethnictouch/internal/repository"
	"fmt"
	"math/rand"
	"net/http"
	"time"

	"ethnictouch/internal/middleware"
	"ethnictouch/internal/models"
	"ethnictouch/internal/service"
)

type SpinHandler struct {
	spin      func(context.Context, string, func(int, *models.SpinWheelStats) *models.Coupon) error
	configSvc service.ConfigService
}

func NewSpinHandler(spin func(context.Context, string, func(int, *models.SpinWheelStats) *models.Coupon) error, configSvc service.ConfigService) *SpinHandler {
	return &SpinHandler{spin: spin, configSvc: configSvc}
}

type SpinResponse struct {
	SegmentIndex int            `json:"segmentIndex"`
	Coupon       *models.Coupon `json:"coupon,omitempty"`
}

func (h *SpinHandler) HandleSpin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	userID := middleware.CustomerFromContext(r.Context()).UID
	if userID == "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	config, err := h.configSvc.GetSpinWheelConfig()
	if err != nil || config == nil || !config.Enabled {
		http.Error(w, "Spin & Win is currently disabled", http.StatusForbidden)
		return
	}

	var resp SpinResponse
	err = h.spin(r.Context(), userID, func(spinCount int, stats *models.SpinWheelStats) *models.Coupon {
		resp = chooseSpinReward(userID, spinCount == 0, config, stats)
		return resp.Coupon
	})
	if err != nil {
		if errors.Is(err, repository.ErrNoSpinTickets) {
			http.Error(w, "No spins available. Place an order to earn more spins!", http.StatusForbidden)
			return
		}
		http.Error(w, "Spin could not be confirmed. Refresh your balance before trying again.", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
}

func chooseSpinReward(userID string, isFirstTime bool, config *models.SpinWheelConfig, stats *models.SpinWheelStats) SpinResponse {
	segmentIndex := -1

	// Check triggers for Free Kurthi
	triggeredFreeKurthi := false
	if stats.NewUsersSinceLastKurthi >= config.NewUserKurthiThreshold && config.NewUserKurthiThreshold > 0 {
		triggeredFreeKurthi = true
		stats.NewUsersSinceLastKurthi = 0
	} else if stats.OrdersSinceLastKurthi >= config.OrderKurthiThreshold && config.OrderKurthiThreshold > 0 {
		triggeredFreeKurthi = true
		stats.OrdersSinceLastKurthi = 0
	}

	if triggeredFreeKurthi {
		segmentIndex = 0 // 0 = Free Kurthi
	} else {
		// Pure Probabilities
		var probs models.SpinWheelProbs
		if isFirstTime {
			probs = config.FirstTimeProbs
		} else {
			probs = config.ReturningProbs
		}

		probabilities := []int{0, probs.Prob5Off, probs.Prob10Off, probs.ProbBetterLuck}

		roll := rand.Intn(100)
		sum := 0
		for i, p := range probabilities {
			sum += p
			if roll < sum {
				segmentIndex = i
				break
			}
		}

		if segmentIndex == -1 {
			segmentIndex = 3 // Fallback to Better Luck
		}
	}

	response := SpinResponse{SegmentIndex: segmentIndex}
	var prefix string
	var discount float64
	switch segmentIndex {
	case 0:
		prefix, discount = "SPIN-FREEKURTHI", 100
	case 1, 2:
		discount = float64(segmentIndex * 5)
		prefix = fmt.Sprintf("SPIN-%dOFF", int(discount))
		if !isFirstTime {
			prefix = fmt.Sprintf("SPIN-KURTHI-%dOFF", int(discount))
		}
	default:
		return response
	}
	response.Coupon = &models.Coupon{
		Code: prefix, Type: "percentage", Value: discount, UsageLimit: 1,
		UserID: userID, IsActive: true, ExpiryDate: time.Now().AddDate(0, 0, 7).Format(time.RFC3339),
	}
	return response
}

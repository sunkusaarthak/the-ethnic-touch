package handlers

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"ethnictouch/internal/models"
	"ethnictouch/internal/service"
)

type ConfigHandler struct {
	flashCatalog service.ProductService
	configSvc    service.ConfigService
	couponSvc    service.CouponService
}

func (h *ConfigHandler) SetFlashCatalog(catalog service.ProductService) { h.flashCatalog = catalog }

func NewConfigHandler(configSvc service.ConfigService, couponSvc service.CouponService) *ConfigHandler {
	return &ConfigHandler{
		configSvc: configSvc,
		couponSvc: couponSvc,
	}
}

func (h *ConfigHandler) HandleGetSpinConfig(w http.ResponseWriter, r *http.Request) {
	h.getSpinConfig(w, r, false)
}

func (h *ConfigHandler) HandleGetAdminSpinConfig(w http.ResponseWriter, r *http.Request) {
	h.getSpinConfig(w, r, true)
}

func (h *ConfigHandler) getSpinConfig(w http.ResponseWriter, r *http.Request, includeSettings bool) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	config, err := h.configSvc.GetSpinWheelConfig()
	if err != nil {
		http.Error(w, "Failed to load config", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if !includeSettings {
		json.NewEncoder(w).Encode(map[string]bool{"enabled": config.Enabled})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(config)
}

func (h *ConfigHandler) HandleUpdateSpinConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var config models.SpinWheelConfig
	if err := json.NewDecoder(r.Body).Decode(&config); err != nil {
		http.Error(w, "Invalid input data", http.StatusBadRequest)
		return
	}

	if err := h.configSvc.UpdateSpinWheelConfig(&config); err != nil {
		http.Error(w, "Failed to update config", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"message": "Config updated successfully"})
}

func (h *ConfigHandler) HandleGetSpinStats(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	stats, err := h.configSvc.GetSpinWheelStats()
	if err != nil {
		http.Error(w, "Failed to load stats", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(stats)
}

func (h *ConfigHandler) HandleGetAuthConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	config, err := h.configSvc.GetAuthConfig()
	if err != nil {
		http.Error(w, "Failed to load auth config", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(config)
}

func (h *ConfigHandler) HandleUpdateAuthConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var config models.AuthConfig
	if err := json.NewDecoder(r.Body).Decode(&config); err != nil {
		http.Error(w, "Invalid input data", http.StatusBadRequest)
		return
	}

	if err := h.configSvc.UpdateAuthConfig(&config); err != nil {
		http.Error(w, "Failed to update auth config", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"message": "Auth Config updated successfully"})
}

func (h *ConfigHandler) HandleGetCheckoutConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	config, err := h.configSvc.GetCheckoutConfig()
	if err != nil {
		http.Error(w, "Failed to load checkout config", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(config)
}

func (h *ConfigHandler) HandleUpdateCheckoutConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var config models.CheckoutConfig
	if err := json.NewDecoder(r.Body).Decode(&config); err != nil {
		http.Error(w, "Invalid input data", http.StatusBadRequest)
		return
	}

	if config.ShippingCutoffHour < 0 || config.ShippingCutoffHour > 23 {
		http.Error(w, "shipping_cutoff_hour must be between 0 and 23", http.StatusBadRequest)
		return
	}
	if config.PickupHoldHours < 0 {
		http.Error(w, "pickup_hold_hours must be 0 or greater", http.StatusBadRequest)
		return
	}

	if err := h.configSvc.UpdateCheckoutConfig(&config); err != nil {
		http.Error(w, "Failed to update checkout config", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"message": "Checkout Config updated successfully"})
}

func (h *ConfigHandler) recalculateFlashDropTiming(fd *models.FlashDropConfig) {
	now := time.Now()
	fd.FeaturedProductID = ""
	fd.FeaturedProduct = nil
	durationMinutes := fd.DurationHours*60 + fd.DurationMins
	if durationMinutes <= 0 || durationMinutes > 72*60+59 {
		durationMinutes = 360
	}
	duration := time.Duration(durationMinutes) * time.Minute
	anchor, _ := time.Parse(time.RFC3339, fd.CycleStartedAt)
	var previousManual string
	if fd.Mode == "manual" {
		deadline, _ := time.Parse(time.RFC3339, fd.ExpiresAt)
		if now.Before(deadline) {
			fd.FeaturedProductID = fd.ProductID
			if h.flashCatalog != nil {
				product, err := h.flashCatalog.GetProductByID(fd.ProductID)
				if err == nil && product != nil && spotlightInStock(*product) {
					fd.FeaturedProduct = product
				}
			}
			setFlashDeadline(fd, now, deadline)
			return
		}
		previousManual = fd.ProductID
		anchor = deadline
	}
	fd.Mode = "random"
	if fd.RotationMinutes > 0 && fd.RotationMinutes <= 72*60+59 {
		duration = time.Duration(fd.RotationMinutes) * time.Minute
	}
	if anchor.IsZero() || anchor.After(now) {
		anchor = time.Unix(0, 0).UTC()
	}
	cycle := int64(now.Sub(anchor) / duration)
	deadline := anchor.Add(time.Duration(cycle+1) * duration)
	fd.CycleStartedAt = anchor.Format(time.RFC3339)
	setFlashDeadline(fd, now, deadline)
	if h.flashCatalog == nil {
		return
	}
	products, _, err := h.flashCatalog.GetProducts(nil)
	if err != nil {
		return
	}
	ids := make([]string, 0, len(products))
	for _, product := range products {
		if spotlightInStock(product) {
			ids = append(ids, product.ID)
		}
	}
	fd.FeaturedProductID = rotatingSpotlight(ids, anchor.Format(time.RFC3339), previousManual, cycle)
	for i := range products {
		if products[i].ID == fd.FeaturedProductID {
			fd.FeaturedProduct = &products[i]
			break
		}
	}
}

func spotlightInStock(product models.Product) bool {
	if product.IsPreorder {
		return false
	}
	if product.Stock > 0 {
		return true
	}
	for _, quantity := range product.SizesStock {
		if quantity > 0 {
			return true
		}
	}
	return false
}

func setFlashDeadline(fd *models.FlashDropConfig, now, deadline time.Time) {
	fd.ServerTime = now.Format(time.RFC3339Nano)
	fd.NextChangeAt = deadline.Format(time.RFC3339Nano)
	remaining := int((deadline.Sub(now) + time.Second - 1) / time.Second)
	fd.HoursLeft = remaining / 3600
	fd.MinutesLeft = remaining / 60 % 60
	fd.SecondsLeft = remaining % 60
}

func rotatingSpotlight(ids []string, seed, previousManual string, cycle int64) string {
	if len(ids) == 0 {
		return ""
	}
	round := cycle / int64(len(ids))
	if len(ids) > 2 && round > 0 {
		previous := append([]string(nil), ids...)
		shuffleSpotlight(previous, seed, round-1)
		previousManual = previous[len(previous)-1]
	}
	if len(ids) < 3 {
		// With two choices, avoiding repeats means alternating.
		round = 0
	}
	shuffleSpotlight(ids, seed, round)
	if len(ids) > 1 && ids[0] == previousManual {
		ids[0], ids[1] = ids[1], ids[0]
	}
	return ids[cycle%int64(len(ids))]
}

func shuffleSpotlight(ids []string, seed string, round int64) {
	salt := fmt.Sprintf("%s:%d:", seed, round)
	sort.Slice(ids, func(i, j int) bool {
		a := sha256.Sum256([]byte(salt + ids[i]))
		b := sha256.Sum256([]byte(salt + ids[j]))
		return bytes.Compare(a[:], b[:]) < 0
	})
}

func (h *ConfigHandler) HandleGetHomepageConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	config, err := h.configSvc.GetHomepageConfig()
	if err != nil {
		http.Error(w, "Failed to load homepage config", http.StatusInternalServerError)
		return
	}

	h.recalculateFlashDropTiming(&config.FlashDrop)
	w.Header().Set("Cache-Control", "no-store")

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(config)
}

func (h *ConfigHandler) HandleUpdateHomepageConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut && r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var config models.HomepageConfig
	if err := json.NewDecoder(r.Body).Decode(&config); err != nil {
		http.Error(w, "Invalid input data", http.StatusBadRequest)
		return
	}

	if config.FlashDrop.Mode == "manual" {
		if config.FlashDrop.ExpiresAt == "" {
			totalMins := config.FlashDrop.DurationHours*60 + config.FlashDrop.DurationMins
			if totalMins <= 0 {
				totalMins = 360
			}
			config.FlashDrop.ExpiresAt = time.Now().Add(time.Duration(totalMins) * time.Minute).Format(time.RFC3339)
		}
	} else {
		config.FlashDrop.Mode = "random"
		config.FlashDrop.ExpiresAt = ""
	}

	if err := h.configSvc.UpdateHomepageConfig(&config); err != nil {
		http.Error(w, "Failed to update homepage config", http.StatusInternalServerError)
		return
	}

	if h.couponSvc != nil && config.VipVoucher.Code != "" {
		code := strings.ToUpper(strings.TrimSpace(config.VipVoucher.Code))
		disc := float64(config.VipVoucher.DiscountPercent)
		if disc <= 0 {
			disc = 10
		}
		_ = h.couponSvc.CreateCoupon(&models.Coupon{
			ID:         "cp_" + strings.ToLower(code),
			Code:       code,
			Type:       "percentage",
			Value:      disc,
			MinOrder:   0,
			IsActive:   true,
			UsageLimit: 100000,
		})
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"message": "Homepage Config updated successfully"})
}

func (h *ConfigHandler) HandleFlashDropConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		homepageConfig, err := h.configSvc.GetHomepageConfig()
		if err != nil {
			http.Error(w, "Failed to load config", http.StatusInternalServerError)
			return
		}
		h.recalculateFlashDropTiming(&homepageConfig.FlashDrop)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"flash_drop":  homepageConfig.FlashDrop,
			"server_time": time.Now().Format(time.RFC3339),
		})
		return
	}

	if r.Method == http.MethodPut || r.Method == http.MethodPost {
		var req models.FlashDropConfig
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "Invalid input data: "+err.Error(), http.StatusBadRequest)
			return
		}

		homepageConfig, err := h.configSvc.GetHomepageConfig()
		if err != nil {
			http.Error(w, "Failed to load current homepage config", http.StatusInternalServerError)
			return
		}

		if req.Mode == "manual" {
			if req.RotationMinutes <= 0 {
				req.RotationMinutes = homepageConfig.FlashDrop.RotationMinutes
			}
			if req.RotationMinutes <= 0 {
				req.RotationMinutes = 360
			}
			totalMins := req.DurationHours*60 + req.DurationMins
			if totalMins <= 0 {
				totalMins = 360 // default 6 hours
				req.DurationHours = 6
				req.DurationMins = 0
			}
			req.ExpiresAt = time.Now().Add(time.Duration(totalMins) * time.Minute).Format(time.RFC3339)
		} else {
			req.Mode = "random"
			req.ExpiresAt = ""
			req.ProductID = ""
			if req.DurationHours <= 0 && req.DurationMins <= 0 {
				req.DurationHours = 6
				req.DurationMins = 0
			}
			req.RotationMinutes = req.DurationHours*60 + req.DurationMins
			req.CycleStartedAt = time.Now().Format(time.RFC3339)
		}

		homepageConfig.FlashDrop = req
		if err := h.configSvc.UpdateHomepageConfig(homepageConfig); err != nil {
			http.Error(w, "Failed to save flash drop configuration", http.StatusInternalServerError)
			return
		}
		h.recalculateFlashDropTiming(&homepageConfig.FlashDrop)

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"message":     "Flash Spotlight Drop configuration updated successfully",
			"flash_drop":  homepageConfig.FlashDrop,
			"server_time": time.Now().Format(time.RFC3339),
		})
		return
	}

	http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
}

func (h *ConfigHandler) HandleUpdateInstagramConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut && r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var instaConfig models.InstagramConfig
	if err := json.NewDecoder(r.Body).Decode(&instaConfig); err != nil {
		http.Error(w, "Invalid input data: "+err.Error(), http.StatusBadRequest)
		return
	}

	homepageConfig, err := h.configSvc.GetHomepageConfig()
	if err != nil {
		http.Error(w, "Failed to load current homepage config", http.StatusInternalServerError)
		return
	}

	homepageConfig.Instagram = instaConfig

	if err := h.configSvc.UpdateHomepageConfig(homepageConfig); err != nil {
		http.Error(w, "Failed to update Instagram configuration", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"message":   "Instagram Reels configuration updated successfully",
		"instagram": homepageConfig.Instagram,
	})
}

// HandleFetchInstagramThumbnail fetches and caches the authentic thumbnail of any Instagram Reel URL
func (h *ConfigHandler) HandleFetchInstagramThumbnail(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.URL == "" {
		http.Error(w, "Missing or invalid Instagram URL", http.StatusBadRequest)
		return
	}

	thumbURL, reelCode, err := fetchAndSaveInstaThumbnail(req.URL)
	if err != nil {
		http.Error(w, "Failed to fetch Instagram thumbnail: "+err.Error(), http.StatusInternalServerError)
		return
	}

	videoURL := ""
	if reelCode != "" {
		if v, vErr := fetchInstaVideoURL(reelCode); vErr == nil {
			videoURL = v
			cacheReelVideo(reelCode, v)
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"success":   true,
		"thumbnail": thumbURL,
		"videoUrl":  videoURL,
		"reelCode":  reelCode,
	})
}

type cachedReelVideo struct {
	url       string
	expiresAt time.Time
}

var (
	reelVideoCache   = make(map[string]cachedReelVideo)
	reelVideoCacheMu sync.RWMutex
	reelCodePattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)
	reelFetchSlots   = make(chan struct{}, 6)
)

// HandleGetInstagramReelVideo resolves direct playable MP4 video stream from an Instagram Reel code/URL
func (h *ConfigHandler) HandleGetInstagramReelVideo(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	code := r.URL.Query().Get("code")
	rawURL := r.URL.Query().Get("url")

	if code == "" && rawURL != "" {
		reCode := regexp.MustCompile(`/reel/([A-Za-z0-9_-]+)`)
		if m := reCode.FindStringSubmatch(rawURL); len(m) > 1 {
			code = m[1]
		}
	}

	if !reelCodePattern.MatchString(code) {
		http.Error(w, "Invalid reel code", http.StatusBadRequest)
		return
	}

	// Check cache
	reelVideoCacheMu.RLock()
	if item, found := reelVideoCache[code]; found && time.Now().Before(item.expiresAt) {
		reelVideoCacheMu.RUnlock()
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"success":  true,
			"videoUrl": item.url,
			"reelCode": code,
			"cached":   true,
		})
		return
	}
	reelVideoCacheMu.RUnlock()

	// Fetch directly from Instagram embed
	select {
	case reelFetchSlots <- struct{}{}:
		defer func() { <-reelFetchSlots }()
	default:
		http.Error(w, "Reel lookup is busy", http.StatusTooManyRequests)
		return
	}
	videoURL, err := fetchInstaVideoURL(code)
	if err != nil {
		http.Error(w, "Failed to resolve reel video: "+err.Error(), http.StatusBadGateway)
		return
	}

	cacheReelVideo(code, videoURL)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"success":  true,
		"videoUrl": videoURL,
		"reelCode": code,
		"cached":   false,
	})
}

func cacheReelVideo(code, videoURL string) {
	// Cache for 24 hours
	reelVideoCacheMu.Lock()
	now := time.Now()
	var oldestCode string
	var oldestExpiry time.Time
	for key, entry := range reelVideoCache {
		if !now.Before(entry.expiresAt) {
			delete(reelVideoCache, key)
		} else if oldestCode == "" || entry.expiresAt.Before(oldestExpiry) {
			oldestCode, oldestExpiry = key, entry.expiresAt
		}
	}
	if len(reelVideoCache) >= 256 {
		delete(reelVideoCache, oldestCode)
	}
	reelVideoCache[code] = cachedReelVideo{
		url:       videoURL,
		expiresAt: now.Add(24 * time.Hour),
	}
	reelVideoCacheMu.Unlock()

}

func fetchInstaVideoURL(reelCode string) (string, error) {
	embedURL := fmt.Sprintf("https://www.instagram.com/reel/%s/embed/", reelCode)

	client := &http.Client{
		Timeout: 12 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 || req.URL.Scheme != "https" || req.URL.Host != "www.instagram.com" || req.URL.User != nil {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}
	req, err := http.NewRequest("GET", embedURL, nil)
	if err != nil {
		return "", fmt.Errorf("invalid request: %w", err)
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")

	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("failed to fetch instagram embed: %w", err)
	}
	defer resp.Body.Close()

	const maxEmbedBytes = 2 << 20
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("Instagram embed returned status %d", resp.StatusCode)
	}
	bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, maxEmbedBytes+1))
	if err != nil {
		return "", fmt.Errorf("failed to read response: %w", err)
	}
	if len(bodyBytes) > maxEmbedBytes {
		return "", fmt.Errorf("Instagram embed exceeds byte limit")
	}

	bodyStr := string(bodyBytes)
	re := regexp.MustCompile(`video_url\\*":\\*"([^"]+?\.mp4[^"]*?)"`)
	matches := re.FindStringSubmatch(bodyStr)
	if len(matches) < 2 {
		return "", fmt.Errorf("video_url not found in embed")
	}

	rawVideoURL := matches[1]
	cleanURL := strings.ReplaceAll(rawVideoURL, `\/`, `/`)
	cleanURL = strings.ReplaceAll(cleanURL, `\`, "")
	cleanURL = strings.ReplaceAll(cleanURL, `\u0026`, "&")

	return cleanURL, nil
}

// HandleSyncAllInstagramThumbnails iterates over all configured reels and refreshes thumbnails from Instagram
func (h *ConfigHandler) HandleSyncAllInstagramThumbnails(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	hpConfig, err := h.configSvc.GetHomepageConfig()
	if err != nil {
		http.Error(w, "Failed to load homepage config", http.StatusInternalServerError)
		return
	}

	updatedCount := 0
	for i := range hpConfig.Instagram.Reels {
		reel := &hpConfig.Instagram.Reels[i]
		if reel.InstagramURL != "" {
			thumbPath, code, err := fetchAndSaveInstaThumbnail(reel.InstagramURL)
			if err == nil && thumbPath != "" {
				reel.Thumbnail = thumbPath
				if code != "" && reel.ReelCode == "" {
					reel.ReelCode = code
				}
				updatedCount++
			}
		}
	}

	if err := h.configSvc.UpdateHomepageConfig(hpConfig); err != nil {
		http.Error(w, "Failed to update homepage config: "+err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"success":      true,
		"updatedCount": updatedCount,
		"reels":        hpConfig.Instagram.Reels,
	})
}

var (
	instaHTTPTransport http.RoundTripper = nil
	instaLookupIP                        = net.LookupIP
)

func isAllowedInstagramHost(hostname string) bool {
	hostname = strings.ToLower(strings.TrimSpace(hostname))
	if h, _, err := net.SplitHostPort(hostname); err == nil {
		hostname = h
	}
	allowedExact := map[string]bool{
		"instagram.com":     true,
		"www.instagram.com": true,
		"instagr.am":        true,
		"www.instagr.am":    true,
	}
	return allowedExact[hostname]
}

func isAllowedMediaCDNHost(hostname string) bool {
	hostname = strings.ToLower(strings.TrimSpace(hostname))
	if h, _, err := net.SplitHostPort(hostname); err == nil {
		hostname = h
	}
	if isAllowedInstagramHost(hostname) {
		return true
	}
	if hostname == "cdninstagram.com" || hostname == "fbcdn.net" {
		return true
	}
	for _, suffix := range []string{".cdninstagram.com", ".fbcdn.net"} {
		if strings.HasSuffix(hostname, suffix) {
			return true
		}
	}
	return false
}

func validateSafePublicHost(hostname string) error {
	hostname = strings.ToLower(strings.TrimSpace(hostname))
	if h, _, err := net.SplitHostPort(hostname); err == nil {
		hostname = h
	}

	ips, err := instaLookupIP(hostname)
	if err != nil {
		return fmt.Errorf("failed to resolve host %s: %w", hostname, err)
	}
	if len(ips) == 0 {
		return fmt.Errorf("no IP resolved for host %s", hostname)
	}
	for _, ip := range ips {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() {
			return fmt.Errorf("host %s resolves to restricted/internal IP %s", hostname, ip.String())
		}
	}
	return nil
}

func fetchAndSaveInstaThumbnail(rawURL string) (string, string, error) {
	parsedURL, err := url.Parse(rawURL)
	if err != nil {
		return "", "", fmt.Errorf("invalid URL: %w", err)
	}
	if parsedURL.Scheme != "https" {
		return "", "", fmt.Errorf("disallowed URL scheme %q: only https is permitted", parsedURL.Scheme)
	}
	initialHost := parsedURL.Hostname()
	if !isAllowedInstagramHost(initialHost) {
		return "", "", fmt.Errorf("disallowed hostname %q: only official instagram hosts permitted", initialHost)
	}
	if err := validateSafePublicHost(initialHost); err != nil {
		return "", "", fmt.Errorf("prohibited host resolution: %w", err)
	}

	// Extract reel code if present
	reCode := regexp.MustCompile(`/reel/([A-Za-z0-9_-]+)`)
	matches := reCode.FindStringSubmatch(rawURL)
	reelCode := ""
	if len(matches) > 1 {
		reelCode = matches[1]
	}

	client := &http.Client{
		Timeout:   15 * time.Second,
		Transport: instaHTTPTransport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return fmt.Errorf("too many redirects (max 5)")
			}
			if req.URL.Scheme != "https" {
				return fmt.Errorf("redirect to non-https scheme: %s", req.URL.Scheme)
			}
			h := req.URL.Hostname()
			if !isAllowedInstagramHost(h) && !isAllowedMediaCDNHost(h) {
				return fmt.Errorf("redirect to disallowed host: %s", h)
			}
			if err := validateSafePublicHost(h); err != nil {
				return fmt.Errorf("redirect to prohibited host: %w", err)
			}
			return nil
		},
	}

	req, err := http.NewRequest("GET", rawURL, nil)
	if err != nil {
		return "", reelCode, fmt.Errorf("invalid request: %w", err)
	}
	req.Header.Set("User-Agent", "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.html)")
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")

	resp, err := client.Do(req)
	if err != nil {
		return "", reelCode, fmt.Errorf("failed to fetch instagram page: %w", err)
	}
	defer resp.Body.Close()

	const maxPageBytes = 5 << 20 // 5 MB
	lrPage := io.LimitReader(resp.Body, maxPageBytes+1)
	bodyBytes, err := io.ReadAll(lrPage)
	if err != nil {
		return "", reelCode, fmt.Errorf("failed to read response: %w", err)
	}
	if int64(len(bodyBytes)) > maxPageBytes {
		return "", reelCode, fmt.Errorf("instagram page response exceeds 5MB limit")
	}

	bodyStr := string(bodyBytes)
	ogImageRe := regexp.MustCompile(`(?i)<meta\s+[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']`)
	ogMatches := ogImageRe.FindStringSubmatch(bodyStr)
	if len(ogMatches) < 2 {
		ogImageRe2 := regexp.MustCompile(`(?i)<meta\s+[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']`)
		ogMatches = ogImageRe2.FindStringSubmatch(bodyStr)
	}

	if len(ogMatches) < 2 {
		return "", reelCode, fmt.Errorf("could not find og:image in instagram response")
	}

	imgURL := html.UnescapeString(ogMatches[1])
	parsedImgURL, err := url.Parse(imgURL)
	if err != nil {
		return "", reelCode, fmt.Errorf("invalid image URL in metadata: %w", err)
	}
	if parsedImgURL.Scheme != "https" {
		return "", reelCode, fmt.Errorf("image URL scheme %q not permitted", parsedImgURL.Scheme)
	}
	imgHost := parsedImgURL.Hostname()
	if !isAllowedMediaCDNHost(imgHost) {
		return "", reelCode, fmt.Errorf("image host %q is not an allowed CDN host", imgHost)
	}
	if err := validateSafePublicHost(imgHost); err != nil {
		return "", reelCode, fmt.Errorf("prohibited image host resolution: %w", err)
	}

	imgReq, err := http.NewRequest("GET", imgURL, nil)
	if err != nil {
		return "", reelCode, fmt.Errorf("failed to create image request: %w", err)
	}
	imgReq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")

	imgResp, err := client.Do(imgReq)
	if err != nil {
		return "", reelCode, fmt.Errorf("failed to download image: %w", err)
	}
	defer imgResp.Body.Close()

	if imgResp.StatusCode != http.StatusOK {
		return "", reelCode, fmt.Errorf("image download returned status %d", imgResp.StatusCode)
	}

	const maxImageBytes = 5 << 20 // 5 MB
	lrImg := io.LimitReader(imgResp.Body, maxImageBytes+1)
	imgBytes, err := io.ReadAll(lrImg)
	if err != nil {
		return "", reelCode, fmt.Errorf("failed to read image bytes: %w", err)
	}
	if int64(len(imgBytes)) > maxImageBytes {
		return "", reelCode, fmt.Errorf("downloaded image exceeds 5MB limit")
	}
	if len(imgBytes) == 0 {
		return "", reelCode, fmt.Errorf("downloaded image is empty")
	}

	// Verify image MIME type
	detectedType := http.DetectContentType(imgBytes)
	if !strings.HasPrefix(detectedType, "image/") {
		return "", reelCode, fmt.Errorf("downloaded content is not a valid image format (detected %s)", detectedType)
	}

	// Create directory if not exists
	outDir := filepath.Join("frontend", "public", "images", "reels")
	if err := os.MkdirAll(outDir, 0755); err != nil {
		return "", reelCode, fmt.Errorf("failed to create reels dir: %w", err)
	}

	fileName := ""
	if reelCode != "" {
		fileName = fmt.Sprintf("reel_%s.jpg", reelCode)
	} else {
		fileName = fmt.Sprintf("reel_%d.jpg", time.Now().UnixNano())
	}

	// Try uploading to Cloudflare R2 if configured (production)
	if r2URL, err := uploadToR2(imgBytes, fileName, detectedType); err == nil && r2URL != "" {
		return r2URL, reelCode, nil
	}

	filePath := filepath.Join(outDir, fileName)
	if err := os.WriteFile(filePath, imgBytes, 0644); err != nil {
		return "", reelCode, fmt.Errorf("failed to save image to disk: %w", err)
	}

	thumbLocalPath := fmt.Sprintf("/images/reels/%s", fileName)
	return thumbLocalPath, reelCode, nil
}

func (h *ConfigHandler) HandleGetPreorderPickupConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	config, err := h.configSvc.GetPreorderPickupConfig()
	if err != nil {
		http.Error(w, "Failed to load preorder pickup config", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(config)
}

func (h *ConfigHandler) HandleUpdatePreorderPickupConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut && r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var config models.PreorderPickupConfig
	if err := json.NewDecoder(r.Body).Decode(&config); err != nil {
		http.Error(w, "Invalid input data", http.StatusBadRequest)
		return
	}

	if err := h.configSvc.UpdatePreorderPickupConfig(&config); err != nil {
		http.Error(w, "Failed to update preorder pickup config", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"message": "Preorder pickup config updated successfully"})
}

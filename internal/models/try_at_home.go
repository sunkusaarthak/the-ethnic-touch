package models

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	TryAtHomeFeePaise          = 7900
	TryAtHomePerLine           = 2
	TryAtHomePerOrder          = 4
	TryAtHomeMaxPerTicket      = 2
	TryAtHomeTerms             = "try-at-home-v1"
	TryAtHomeHold              = 30 * time.Minute
	TryAtHomeWindow            = 48 * time.Hour
	TryAtHomeReminderAfter     = 24 * time.Hour
	TryOnTicketValidity        = 30 * 24 * time.Hour
	TryOnTicketReminderBefore  = 3 * 24 * time.Hour
	TryAtHomeRequestStandalone = "STANDALONE"
	TryAtHomeRequestOrderAddon = "ORDER_ADDON"
)

type TryOnTicket struct {
	ID            int64      `json:"id"`
	UserID        string     `json:"userId,omitempty"`
	Source        string     `json:"source"`
	SourceOrderID string     `json:"sourceOrderId,omitempty"`
	Status        string     `json:"status"`
	CheckoutID    string     `json:"checkoutId,omitempty"`
	IssuedAt      time.Time  `json:"issuedAt"`
	ExpiresAt     time.Time  `json:"expiresAt"`
	UsedAt        *time.Time `json:"usedAt,omitempty"`
}

type TryAtHomeSummary struct {
	Enabled         bool          `json:"enabled"`
	AvailableCount  int           `json:"availableCount"`
	MaxPerTicket    int           `json:"maxPerTicket"`
	RadiusKM        int           `json:"radiusKm"`
	AllowedAreas    []string      `json:"allowedAreas"`
	Tickets         []TryOnTicket `json:"tickets"`
	EarnedTickets   []TryOnTicket `json:"earnedTickets"`
	NextExpiringAt  *time.Time    `json:"nextExpiringAt,omitempty"`
	StarterGranted  bool          `json:"starterGranted"`
}

type TryAtHomeCartItemInput struct {
	ProductID string `json:"productId"`
	Size      string `json:"size"`
	Quantity  int    `json:"quantity"`
}

type TryAtHomeAddressInput struct {
	FullName    string   `json:"fullName"`
	Phone       string   `json:"phone"`
	AddressLine string   `json:"addressLine"`
	City        string   `json:"city"`
	State       string   `json:"state"`
	ZIPCode     string   `json:"zipCode"`
	Latitude    *float64 `json:"latitude,omitempty"`
	Longitude   *float64 `json:"longitude,omitempty"`
}

type TryAtHomeValidationCheck struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

type TryAtHomeValidationResult struct {
	Valid            bool                       `json:"valid"`
	AvailableTickets int                        `json:"availableTickets"`
	MaxPerTicket     int                        `json:"maxPerTicket"`
	SelectedUnits    int                        `json:"selectedUnits"`
	MatchedBy        string                     `json:"matchedBy,omitempty"`
	Checks           []TryAtHomeValidationCheck `json:"checks"`
}

type TryAtHomeRequestView struct {
	ID              string          `json:"id"`
	RequestType     string          `json:"requestType"`
	Status          string          `json:"status"`
	OrderID         string          `json:"orderId,omitempty"`
	CustomerEmail   string          `json:"customerEmail,omitempty"`
	ShippingName    string          `json:"shippingName,omitempty"`
	ShippingPhone   string          `json:"shippingPhone,omitempty"`
	ShippingAddress string          `json:"shippingAddress,omitempty"`
	ShippingCity    string          `json:"shippingCity,omitempty"`
	ShippingState   string          `json:"shippingState,omitempty"`
	ShippingZIPCode string          `json:"shippingZipCode,omitempty"`
	ShippingLat     *float64        `json:"shippingLat,omitempty"`
	ShippingLng     *float64        `json:"shippingLng,omitempty"`
	TicketID        *int64          `json:"ticketId,omitempty"`
	TicketRefunded  bool            `json:"ticketRefunded"`
	SubmittedAt     *time.Time      `json:"submittedAt,omitempty"`
	ExpiresAt       *time.Time      `json:"expiresAt,omitempty"`
	CanCancel       bool            `json:"canCancel"`
	CanConfirm      bool            `json:"canConfirm"`
	Items           []TryAtHomeItem `json:"items"`
}

type TryAtHomeConfirmItem struct {
	ItemID        int64   `json:"itemId"`
	CheckoutID    string  `json:"checkoutId"`
	ProductID     string  `json:"productId"`
	Name          string  `json:"name"`
	SKU           string  `json:"sku"`
	Colour        string  `json:"colour"`
	Size          string  `json:"size"`
	ImageURL      string  `json:"imageUrl"`
	Path          string  `json:"path"`
	Price         float64 `json:"price"`
	OriginalPrice float64 `json:"originalPrice,omitempty"`
	InStock       bool    `json:"inStock"`
	AvailableQty  int     `json:"availableQty"`
	ExpiresAt     *time.Time `json:"expiresAt,omitempty"`
}

type TryAtHomeConfirmPreview struct {
	Items           []TryAtHomeConfirmItem `json:"items"`
	Subtotal        float64                `json:"subtotal"`
	ShippingName    string                 `json:"shippingName"`
	ShippingPhone   string                 `json:"shippingPhone"`
	ShippingAddress string                 `json:"shippingAddress"`
	ShippingCity    string                 `json:"shippingCity"`
	ShippingState   string                 `json:"shippingState"`
	ShippingZIPCode string                 `json:"shippingZipCode"`
}

type TryAtHomeBagItem struct {
	ProductID string `json:"productId"`
	Name      string `json:"name"`
	SKU       string `json:"sku,omitempty"`
	Colour    string `json:"colour,omitempty"`
	Size      string `json:"size"`
	Count     int    `json:"count"`
}

type TryAtHomeRouteStop struct {
	StopNumber         int                `json:"stopNumber"`
	CheckoutID         string             `json:"checkoutId"`
	Status             string             `json:"status"`
	CustomerName       string             `json:"customerName,omitempty"`
	CustomerEmail      string             `json:"customerEmail,omitempty"`
	Phone              string             `json:"phone"`
	Address            string             `json:"address,omitempty"`
	Latitude           float64            `json:"latitude"`
	Longitude          float64            `json:"longitude"`
	MapsURL            string             `json:"mapsUrl"`
	DistanceFromPrevKM float64            `json:"distanceFromPrevKm"`
	Items              []TryAtHomeBagItem `json:"items"`
}

type TryAtHomeRoutePlan struct {
	StartLabel         string               `json:"startLabel"`
	StartLat           float64              `json:"startLat"`
	StartLng           float64              `json:"startLng"`
	RequestedCount     int                  `json:"requestedCount"`
	StopCount          int                  `json:"stopCount"`
	TotalDistanceKM    float64              `json:"totalDistanceKm"`
	MapsRouteURL       string               `json:"mapsRouteUrl,omitempty"`
	Stops              []TryAtHomeRouteStop `json:"stops"`
	BagSummary         []TryAtHomeBagItem   `json:"bagSummary"`
	MissingCoordinates []string             `json:"missingCoordinates"`
}

type TryAtHomeSettings struct {
	Enabled  bool `json:"enabled"`
	MaxItems int  `json:"maxItems"`
}

type TryAtHomeCatalogItem struct {
	TryAtHomeVariant
	Name       string `json:"name"`
	SKU        string `json:"sku"`
	ImageURL   string `json:"imageUrl"`
	Path       string `json:"path"`
	PricePaise int64  `json:"pricePaise"`
	Available  int    `json:"available"`
	Enabled    bool   `json:"enabled"`
}

type TryAtHomeDraftItem struct {
	TryAtHomeSelection
	PricePaise int64 `json:"pricePaise"`
}

type TryAtHomeDraft struct {
	ID      string               `json:"id"`
	Version int64                `json:"version"`
	OrderID string               `json:"orderId,omitempty"`
	Terms   string               `json:"terms,omitempty"`
	Items   []TryAtHomeDraftItem `json:"items"`
	UID     string               `json:"-"`
}

type TryAtHomeItem struct {
	TryAtHomeCatalogItem
	ID              int64      `json:"id"`
	CheckoutID      string     `json:"checkoutId,omitempty"`
	RequestType     string     `json:"requestType,omitempty"`
	CheckoutStatus  string     `json:"checkoutStatus,omitempty"`
	OrderID         string     `json:"orderId"`
	CustomerEmail   string     `json:"customerEmail,omitempty"`
	ShippingName    string     `json:"shippingName,omitempty"`
	ShippingPhone   string     `json:"shippingPhone,omitempty"`
	ShippingAddress string     `json:"shippingAddress,omitempty"`
	ShippingCity    string     `json:"shippingCity,omitempty"`
	ShippingState   string     `json:"shippingState,omitempty"`
	ShippingZIPCode string     `json:"shippingZipCode,omitempty"`
	ShippingLat     *float64   `json:"shippingLat,omitempty"`
	ShippingLng     *float64   `json:"shippingLng,omitempty"`
	TicketID        *int64     `json:"ticketId,omitempty"`
	TicketRefunded  bool       `json:"ticketRefunded,omitempty"`
	Status          string     `json:"status"`
	Condition       string     `json:"condition,omitempty"`
	CreatedAt       time.Time  `json:"createdAt"`
	HandedOverAt    *time.Time `json:"handedOverAt,omitempty"`
	ExpiresAt       *time.Time `json:"expiresAt,omitempty"`
	CanBuy          bool       `json:"canBuy"`
	CreditPaise     int64      `json:"creditPaise"`
	PaymentStatus   string     `json:"paymentStatus,omitempty"`
	SaleOrderID     string     `json:"saleOrderId,omitempty"`
	PendingOrderID  string     `json:"pendingOrderId,omitempty"`
}

type TryAtHomePayment struct {
	ItemID            int64  `json:"itemId"`
	Receipt           string `json:"receipt"`
	ProviderOrderID   string `json:"razorpayOrderId"`
	ProviderPaymentID string `json:"-"`
	AmountPaise       int64  `json:"amountPaise"`
	PricePaise        int64  `json:"pricePaise"`
	CreditPaise       int64  `json:"creditPaise"`
	Status            string `json:"status"`
}

// TryAtHomeLine identifies a regular cart line as stored by the cart repository.
type TryAtHomeLine struct {
	ProductID string `json:"productId"`
	Size      string `json:"size"`
}

type TryAtHomeVariant struct {
	ProductID string `json:"productId"`
	Colour    string `json:"colour"`
	Size      string `json:"size"`
}

type TryAtHomeSelection struct {
	MainLine TryAtHomeLine    `json:"mainLine"`
	Variant  TryAtHomeVariant `json:"variant"`
}

// ValidateTryAtHomeSelections takes only eligible lines from the server's
// validated regular order. Quantities and repeated lines add no capacity.
func ValidateTryAtHomeSelections(lines []TryAtHomeLine, selections []TryAtHomeSelection) error {
	if len(selections) > TryAtHomePerOrder {
		return fmt.Errorf("select up to %d Try at Home items per order", TryAtHomePerOrder)
	}
	lineCounts := make(map[TryAtHomeLine]int, len(lines))
	for _, line := range lines {
		line.Size = strings.TrimSpace(line.Size)
		lineCounts[line] = 0
	}
	seen := make(map[TryAtHomeVariant]bool, len(selections))
	for _, selection := range selections {
		line := selection.MainLine
		line.Size = strings.TrimSpace(line.Size)
		count, eligible := lineCounts[line]
		if !eligible {
			return errors.New("each Try at Home item must belong to an eligible cart line")
		}
		if count >= TryAtHomePerLine {
			return fmt.Errorf("select up to %d Try at Home items per cart line", TryAtHomePerLine)
		}
		variant := selection.Variant
		variant.Colour = strings.ToLower(strings.TrimSpace(variant.Colour))
		variant.Size = strings.ToLower(strings.TrimSpace(variant.Size))
		if strings.TrimSpace(variant.ProductID) == "" || variant.Colour == "" || variant.Size == "" {
			return errors.New("product, colour and size are required for Try at Home")
		}
		if seen[variant] {
			return errors.New("a product, colour and size can only be selected once for Try at Home")
		}
		seen[variant] = true
		lineCounts[line] = count + 1
	}
	return nil
}

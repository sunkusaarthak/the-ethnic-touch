package service

import (
	"strings"
	"testing"
	"time"

	"ethnictouch/internal/models"
)

func TestRenderTryAtHomeBookingConfirmation(t *testing.T) {
	lat, lng := 17.42, 78.37
	tid := int64(42)
	submitted := time.Date(2026, 12, 24, 15, 30, 0, 0, time.UTC)
	req := models.TryAtHomeRequestView{
		ID:              "tah_abc123",
		CustomerEmail:   "buyer@example.com",
		ShippingName:    "Asha <script>",
		ShippingPhone:   "7674855289",
		ShippingAddress: "Pinned GPS Location",
		ShippingLat:     &lat,
		ShippingLng:     &lng,
		TicketID:        &tid,
		SubmittedAt:     &submitted,
		Items: []models.TryAtHomeItem{
			{
				ID: 1,
				TryAtHomeCatalogItem: models.TryAtHomeCatalogItem{
					Name:       "Red Printed Kurti",
					PricePaise: 49900,
					ImageURL:   "https://example.com/k.jpg",
					TryAtHomeVariant: models.TryAtHomeVariant{
						Colour: "red",
						Size:   "M",
					},
				},
			},
			{
				ID: 2,
				TryAtHomeCatalogItem: models.TryAtHomeCatalogItem{
					Name:       "Olive Straight Kurti",
					PricePaise: 54900,
					TryAtHomeVariant: models.TryAtHomeVariant{
						Colour: "olive",
						Size:   "XS",
					},
				},
			},
		},
	}

	htmlBody := renderTryAtHomeBookingConfirmationHTML("https://www.theethnictouch.com", req)
	for _, want := range []string{
		"Your Try at Home is confirmed",
		"Booking #tah_abc123",
		"Red Printed Kurti",
		"Olive Straight Kurti",
		"7674855289",
		"google.com/maps/search/?api=1&amp;query=17.420000,78.370000",
		"1 Try-on ticket applied (#42)",
		"/profile/try-at-home",
		"&#8377;0",
	} {
		if !strings.Contains(htmlBody, want) {
			t.Errorf("HTML missing expected substring %q", want)
		}
	}
	if strings.Contains(htmlBody, "<script>") {
		t.Errorf("HTML failed to escape recipient name")
	}

	textBody := renderTryAtHomeBookingConfirmationText("https://www.theethnictouch.com", req)
	for _, want := range []string{"#tah_abc123", "Red Printed Kurti", "7674855289", "Total Due Today: ₹0"} {
		if !strings.Contains(textBody, want) {
			t.Errorf("text body missing expected substring %q", want)
		}
	}
}

package service

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
)

type geocodeTransport func(*http.Request) (*http.Response, error)

func (f geocodeTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestTryAtHomeAddressVerification(t *testing.T) {
	const kmPerDegree = 6371.0088 * math.Pi / 180
	address := TryAtHomeAddress{AddressLine: "12 Test Road", City: "Hyderabad", State: "Telangana", ZIPCode: "500075"}
	tests := []struct {
		name, providerStatus, precision, pin, formatted, sublocality string
		distance                                                     float64
		partial, eligible                                            bool
		wantMatchedPrefix                                            string
		wantError                                                    error
	}{
		{"one metre inside 10km", "OK", "ROOFTOP", "500075", "Hyderabad, Telangana", "", 9.999, false, true, "distance", nil},
		{"one metre outside 10km no allowed area", "OK", "ROOFTOP", "500075", "Secunderabad, Telangana", "", 10.001, false, false, "", nil},
		{"outside 10km but Manikonda", "OK", "ROOFTOP", "500075", "Manikonda, Hyderabad", "Manikonda", 12.5, false, true, "locality:Manikonda", nil},
		{"outside 10km but Puppalaguda spelling", "OK", "ROOFTOP", "500075", "Puppalaguda, Hyderabad", "Puppalaguda", 11.2, false, true, "locality:Puppalguda", nil},
		{"outside 10km but Khajaguda spelling", "OK", "ROOFTOP", "500075", "Khajaguda, Hyderabad", "Khajaguda", 11.0, false, true, "locality:Kajaguda", nil},
		{"outside 10km but Sheikpet spelling", "OK", "ROOFTOP", "500075", "Sheikpet, Hyderabad", "Sheikpet", 11.5, false, true, "locality:Shaikpet", nil},
		{"outside 10km but Friends Colony", "OK", "ROOFTOP", "500075", "Friends Colony, Hyderabad", "Friends Colony", 12.0, false, true, "locality:Friends Colony", nil},
		{"outside 10km but Gachibowly", "OK", "ROOFTOP", "500075", "Gachibowly, Hyderabad", "Gachibowly", 13.0, false, true, "locality:Gachibowly", nil},
		{"outside 10km but Madhapur", "OK", "ROOFTOP", "500075", "Madhapur, Hyderabad", "Madhapur", 14.0, false, true, "locality:Madhapur", nil},
		{"postcode centroid", "OK", "APPROXIMATE", "500075", "Madhapur, Hyderabad", "Madhapur", 1, false, false, "", ErrTryAtHomeAddressUnverified},
		{"partial match", "OK", "ROOFTOP", "500075", "Madhapur, Hyderabad", "Madhapur", 1, true, false, "", ErrTryAtHomeAddressUnverified},
		{"postcode mismatch", "OK", "ROOFTOP", "500081", "Madhapur, Hyderabad", "Madhapur", 1, false, false, "", ErrTryAtHomeAddressUnverified},
		{"provider unavailable", "REQUEST_DENIED", "ROOFTOP", "500075", "Hyderabad", "", 1, false, false, "", ErrTryAtHomeLocationLookup},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			delivery := NewTryAtHomeDelivery("test")
			delivery.client.Transport = geocodeTransport(func(req *http.Request) (*http.Response, error) {
				if req.URL.Query().Get("components") != "country:IN|postal_code:500075" {
					t.Fatalf("wrong components: %s", req.URL.RawQuery)
				}
				sub := ""
				if tc.sublocality != "" {
					sub = fmt.Sprintf(`,{"long_name":%q,"short_name":%q,"types":["sublocality_level_1","sublocality"]}`, tc.sublocality, tc.sublocality)
				}
				body := fmt.Sprintf(`{"status":%q,"results":[{"partial_match":%t,"formatted_address":%q,"address_components":[
					{"long_name":"India","short_name":"IN","types":["country"]},{"long_name":%q,"short_name":%q,"types":["postal_code"]}%s],
					"geometry":{"location_type":%q,"location":{"lat":%.10f,"lng":%.10f}}}]}`,
					tc.providerStatus, tc.partial, tc.formatted, tc.pin, tc.pin, sub, tc.precision,
					kajagudaLakeLatitude+tc.distance/kmPerDegree, kajagudaLakeLongitude)
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			res, err := delivery.Check(context.Background(), address)
			if res.Eligible != tc.eligible || !errors.Is(err, tc.wantError) {
				t.Fatalf("Check = %+v, %v; want eligible=%t, err=%v", res, err, tc.eligible, tc.wantError)
			}
			if tc.wantMatchedPrefix != "" && res.MatchedBy != tc.wantMatchedPrefix {
				t.Fatalf("MatchedBy = %q; want %q", res.MatchedBy, tc.wantMatchedPrefix)
			}
		})
	}

	t.Run("spoofed raw address outside area is rejected", func(t *testing.T) {
		spoof := TryAtHomeAddress{AddressLine: "Madhapur Gachibowly Friends Colony", City: "Bengaluru", State: "Karnataka", ZIPCode: "560001"}
		delivery := NewTryAtHomeDelivery("test")
		delivery.client.Transport = geocodeTransport(func(req *http.Request) (*http.Response, error) {
			body := fmt.Sprintf(`{"status":"OK","results":[{"partial_match":false,"formatted_address":"MG Road, Bengaluru, Karnataka 560001, India","address_components":[
				{"long_name":"India","short_name":"IN","types":["country"]},{"long_name":"560001","short_name":"560001","types":["postal_code"]},
				{"long_name":"MG Road","short_name":"MG Road","types":["route"]}],
				"geometry":{"location_type":"ROOFTOP","location":{"lat":%.10f,"lng":%.10f}}}]}`,
				kajagudaLakeLatitude+500/kmPerDegree, kajagudaLakeLongitude)
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
		})
		res, err := delivery.Check(context.Background(), spoof)
		if err != nil || res.Eligible {
			t.Fatalf("spoofed address should be ineligible: %+v, %v", res, err)
		}
	})

	t.Run("missing geocoding key returns unavailable", func(t *testing.T) {
		delivery := NewTryAtHomeDelivery("")
		_, err := delivery.Check(context.Background(), address)
		if !errors.Is(err, ErrTryAtHomeLocationLookup) {
			t.Fatalf("expected ErrTryAtHomeLocationLookup, got %v", err)
		}
	})

	t.Run("GPS coordinates inside and outside 10km", func(t *testing.T) {
		delivery := NewTryAtHomeDelivery("")
		inRes, err := delivery.CheckCoordinates(kajagudaLakeLatitude+5/kmPerDegree, kajagudaLakeLongitude)
		if err != nil || !inRes.Eligible || inRes.MatchedBy != "gps_distance" {
			t.Fatalf("expected eligible GPS inside 10km, got %+v, %v", inRes, err)
		}
		outRes, err := delivery.CheckCoordinates(kajagudaLakeLatitude+12/kmPerDegree, kajagudaLakeLongitude)
		if err != nil || outRes.Eligible || outRes.DistanceKM <= 10 {
			t.Fatalf("expected ineligible GPS outside 10km, got %+v, %v", outRes, err)
		}
		if _, err := delivery.CheckCoordinates(200, 78); !errors.Is(err, ErrTryAtHomeAddressUnverified) {
			t.Fatalf("expected invalid coord error, got %v", err)
		}
	})
}

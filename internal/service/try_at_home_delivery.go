package service

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const (
	TryAtHomeRadiusKM = 10
	// Centre of the lake feature on OpenStreetMap (way 661188648).
	kajagudaLakeLatitude  = 17.4148
	kajagudaLakeLongitude = 78.3618
)

var TryAtHomeAllowedAreasDisplay = []string{
	"Manikonda",
	"Puppalguda",
	"Kajaguda",
	"Shaikpet",
	"Friends Colony",
	"Gachibowly",
	"Madhapur",
}

type tryAtHomeAreaPattern struct {
	display string
	re      *regexp.Regexp
}

var tryAtHomeAreaPatterns = []tryAtHomeAreaPattern{
	{display: "Manikonda", re: regexp.MustCompile(`\bmanikonda\b`)},
	{display: "Puppalguda", re: regexp.MustCompile(`\bpuppal[a]?guda\b`)},
	{display: "Kajaguda", re: regexp.MustCompile(`\bk[h]?ajaguda\b`)},
	{display: "Shaikpet", re: regexp.MustCompile(`\bsh[ae]ikpet\b`)},
	{display: "Friends Colony", re: regexp.MustCompile(`\bfriends['’]?\s+colony\b`)},
	{display: "Gachibowly", re: regexp.MustCompile(`\bgachibowly\b`)},
	{display: "Madhapur", re: regexp.MustCompile(`\bmadhapur\b`)},
}

const TryAtHomeIneligibleMessage = "Try at Home is available within 10 km of Kajaguda Lake or in Manikonda, Puppalguda, Kajaguda, Shaikpet, Friends Colony, Gachibowly, and Madhapur."

var (
	ErrTryAtHomeAddressUnverified = errors.New("we could not verify this delivery address")
	ErrTryAtHomeLocationLookup    = errors.New("Try at Home address verification is temporarily unavailable")
)

type TryAtHomeAddress struct {
	AddressLine string `json:"addressLine"`
	City        string `json:"city"`
	State       string `json:"state"`
	ZIPCode     string `json:"zipCode"`
}

type TryAtHomeEligibility struct {
	Eligible   bool     `json:"eligible"`
	MatchedBy  string   `json:"matchedBy,omitempty"`
	DistanceKM float64  `json:"distanceKm,omitempty"`
	Latitude   *float64 `json:"latitude,omitempty"`
	Longitude  *float64 `json:"longitude,omitempty"`
	Reason     string   `json:"reason,omitempty"`
}

type TryAtHomeDelivery struct {
	key    string
	client *http.Client
}

func NewTryAtHomeDelivery(key string) *TryAtHomeDelivery {
	return &TryAtHomeDelivery{
		key:    strings.TrimSpace(key),
		client: &http.Client{Timeout: 5 * time.Second},
	}
}

func (d *TryAtHomeDelivery) Configured() bool { return d.key != "" }

func (d *TryAtHomeDelivery) Eligible(ctx context.Context, address TryAtHomeAddress) (bool, error) {
	result, err := d.Check(ctx, address)
	return result.Eligible, err
}

func (d *TryAtHomeDelivery) CheckCoordinates(latitude, longitude float64) (TryAtHomeEligibility, error) {
	if math.IsNaN(latitude) || math.IsInf(latitude, 0) || math.IsNaN(longitude) || math.IsInf(longitude, 0) ||
		latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180 {
		return TryAtHomeEligibility{Reason: "Invalid location coordinates."}, ErrTryAtHomeAddressUnverified
	}
	distance := tryAtHomeDistanceKM(latitude, longitude)
	rounded := math.Round(distance*100) / 100
	latCopy, lngCopy := latitude, longitude
	if distance <= TryAtHomeRadiusKM {
		return TryAtHomeEligibility{
			Eligible:   true,
			MatchedBy:  "gps_distance",
			DistanceKM: rounded,
			Latitude:   &latCopy,
			Longitude:  &lngCopy,
		}, nil
	}
	return TryAtHomeEligibility{
		Eligible:   false,
		MatchedBy:  "gps_distance",
		DistanceKM: rounded,
		Latitude:   &latCopy,
		Longitude:  &lngCopy,
		Reason:     TryAtHomeIneligibleMessage,
	}, nil
}

func (d *TryAtHomeDelivery) Check(ctx context.Context, address TryAtHomeAddress) (TryAtHomeEligibility, error) {
	line := strings.TrimSpace(address.AddressLine)
	city := strings.TrimSpace(address.City)
	state := strings.TrimSpace(address.State)
	pin := strings.TrimSpace(address.ZIPCode)
	if len(line) == 0 || len(line) > 600 || len(city) == 0 || len(city) > 100 ||
		len(state) == 0 || len(state) > 100 || len(pin) != 6 || strings.Trim(pin, "0123456789") != "" {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeAddressUnverified.Error()}, ErrTryAtHomeAddressUnverified
	}
	if !d.Configured() {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeLocationLookup.Error()}, ErrTryAtHomeLocationLookup
	}

	params := url.Values{
		"address":    {strings.Join([]string{line, city, state}, ", ")},
		"components": {"country:IN|postal_code:" + pin},
		"key":        {d.key},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://maps.googleapis.com/maps/api/geocode/json?"+params.Encode(), nil)
	if err != nil {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeLocationLookup.Error()}, ErrTryAtHomeLocationLookup
	}
	response, err := d.client.Do(req)
	if err != nil {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeLocationLookup.Error()}, ErrTryAtHomeLocationLookup
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeLocationLookup.Error()}, ErrTryAtHomeLocationLookup
	}

	var result struct {
		Status  string `json:"status"`
		Results []struct {
			PartialMatch      bool   `json:"partial_match"`
			FormattedAddress  string `json:"formatted_address"`
			AddressComponents []struct {
				LongName  string   `json:"long_name"`
				ShortName string   `json:"short_name"`
				Types     []string `json:"types"`
			} `json:"address_components"`
			Geometry struct {
				LocationType string `json:"location_type"`
				Location     struct {
					Latitude  *float64 `json:"lat"`
					Longitude *float64 `json:"lng"`
				} `json:"location"`
			} `json:"geometry"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 256<<10)).Decode(&result); err != nil {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeLocationLookup.Error()}, ErrTryAtHomeLocationLookup
	}
	if result.Status == "ZERO_RESULTS" {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeAddressUnverified.Error()}, ErrTryAtHomeAddressUnverified
	}
	if result.Status != "OK" {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeLocationLookup.Error()}, ErrTryAtHomeLocationLookup
	}
	if len(result.Results) != 1 {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeAddressUnverified.Error()}, ErrTryAtHomeAddressUnverified
	}
	match := result.Results[0]
	location := match.Geometry.Location
	if match.PartialMatch || match.Geometry.LocationType != "ROOFTOP" || location.Latitude == nil || location.Longitude == nil {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeAddressUnverified.Error()}, ErrTryAtHomeAddressUnverified
	}
	var pinMatches, countryMatches bool
	var localityCandidates []string
	for _, component := range match.AddressComponents {
		for _, componentType := range component.Types {
			switch componentType {
			case "postal_code":
				pinMatches = component.ShortName == pin
			case "country":
				countryMatches = component.ShortName == "IN"
			case "sublocality", "sublocality_level_1", "sublocality_level_2", "sublocality_level_3",
				"neighborhood", "locality", "route", "premise":
				if component.LongName != "" {
					localityCandidates = append(localityCandidates, component.LongName)
				}
				if component.ShortName != "" && component.ShortName != component.LongName {
					localityCandidates = append(localityCandidates, component.ShortName)
				}
			}
		}
	}
	if !pinMatches || !countryMatches {
		return TryAtHomeEligibility{Reason: ErrTryAtHomeAddressUnverified.Error()}, ErrTryAtHomeAddressUnverified
	}
	if match.FormattedAddress != "" {
		localityCandidates = append(localityCandidates, match.FormattedAddress)
	}

	distance := tryAtHomeDistanceKM(*location.Latitude, *location.Longitude)
	latCopy, lngCopy := *location.Latitude, *location.Longitude
	if distance <= TryAtHomeRadiusKM {
		return TryAtHomeEligibility{
			Eligible:   true,
			MatchedBy:  "distance",
			DistanceKM: math.Round(distance*100) / 100,
			Latitude:   &latCopy,
			Longitude:  &lngCopy,
		}, nil
	}
	if area := matchTryAtHomeLocality(localityCandidates); area != "" {
		return TryAtHomeEligibility{
			Eligible:   true,
			MatchedBy:  "locality:" + area,
			DistanceKM: math.Round(distance*100) / 100,
			Latitude:   &latCopy,
			Longitude:  &lngCopy,
		}, nil
	}
	return TryAtHomeEligibility{
		Eligible:   false,
		DistanceKM: math.Round(distance*100) / 100,
		Latitude:   &latCopy,
		Longitude:  &lngCopy,
		Reason:     TryAtHomeIneligibleMessage,
	}, nil
}

func matchTryAtHomeLocality(candidates []string) string {
	for _, raw := range candidates {
		normalized := strings.ToLower(strings.TrimSpace(raw))
		if normalized == "" {
			continue
		}
		for _, pattern := range tryAtHomeAreaPatterns {
			if pattern.re.MatchString(normalized) {
				return pattern.display
			}
		}
	}
	return ""
}

func tryAtHomeDistanceKM(latitude, longitude float64) float64 {
	const earthRadiusKM = 6371.0088
	const radians = math.Pi / 180

	deltaLat := (latitude - kajagudaLakeLatitude) * radians
	deltaLng := (longitude - kajagudaLakeLongitude) * radians
	latTerm := math.Sin(deltaLat / 2)
	lngTerm := math.Sin(deltaLng / 2)
	haversine := latTerm*latTerm +
		math.Cos(kajagudaLakeLatitude*radians)*math.Cos(latitude*radians)*lngTerm*lngTerm
	return 2 * earthRadiusKM * math.Asin(math.Sqrt(min(haversine, 1)))
}

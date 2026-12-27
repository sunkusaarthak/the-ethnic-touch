package service

import (
	"fmt"
	"math"
	"net/url"
	"sort"
	"strings"

	"ethnictouch/internal/models"
)

func haversineKM(lat1, lng1, lat2, lng2 float64) float64 {
	const earthRadiusKM = 6371.0088
	const radians = math.Pi / 180
	dLat := (lat2 - lat1) * radians
	dLng := (lng2 - lng1) * radians
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1*radians)*math.Cos(lat2*radians)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earthRadiusKM * math.Asin(math.Sqrt(min(a, 1)))
}

func GoogleMapsPinURL(lat, lng float64) string {
	return fmt.Sprintf("https://www.google.com/maps/search/?api=1&query=%.6f,%.6f", lat, lng)
}

func GoogleMapsRouteURL(startLat, startLng float64, stops []models.TryAtHomeRouteStop) string {
	if len(stops) == 0 {
		return ""
	}
	// Google Maps web/mobile direction URLs reliably support up to 9 waypoints + destination (10 stops total).
	const maxMapsStops = 10
	if len(stops) > maxMapsStops {
		stops = stops[:maxMapsStops]
	}
	last := stops[len(stops)-1]
	params := url.Values{
		"api":         {"1"},
		"origin":      {fmt.Sprintf("%.6f,%.6f", startLat, startLng)},
		"destination": {fmt.Sprintf("%.6f,%.6f", last.Latitude, last.Longitude)},
		"travelmode":  {"driving"},
	}
	if len(stops) > 1 {
		waypoints := make([]string, 0, len(stops)-1)
		for _, s := range stops[:len(stops)-1] {
			waypoints = append(waypoints, fmt.Sprintf("%.6f,%.6f", s.Latitude, s.Longitude))
		}
		params.Set("waypoints", strings.Join(waypoints, "|"))
	}
	return "https://www.google.com/maps/dir/?" + params.Encode()
}

// OptimizeTryAtHomeRoute selects up to count stops using nearest-neighbor clustering
// from Kajaguda Lake store, refines ordering with 2-opt local search to minimize total
// driving distance (open path), and aggregates exact kurti/size counts to carry in the bag.
func OptimizeTryAtHomeRoute(candidates []models.TryAtHomeRouteStop, count int) models.TryAtHomeRoutePlan {
	plan := models.TryAtHomeRoutePlan{
		StartLabel:     "The Ethnic Touch Store, Kajaguda Lake",
		StartLat:       kajagudaLakeLatitude,
		StartLng:       kajagudaLakeLongitude,
		RequestedCount: count,
		Stops:          []models.TryAtHomeRouteStop{},
		BagSummary:     []models.TryAtHomeBagItem{},
	}
	if len(candidates) == 0 {
		return plan
	}
	limit := len(candidates)
	if count > 0 && count < limit {
		limit = count
	}

	// Step 1: Nearest-neighbor selection from store depot.
	remaining := make([]models.TryAtHomeRouteStop, len(candidates))
	copy(remaining, candidates)
	selected := make([]models.TryAtHomeRouteStop, 0, limit)
	curLat, curLng := kajagudaLakeLatitude, kajagudaLakeLongitude
	for len(selected) < limit && len(remaining) > 0 {
		bestIdx := 0
		bestDist := haversineKM(curLat, curLng, remaining[0].Latitude, remaining[0].Longitude)
		for i := 1; i < len(remaining); i++ {
			d := haversineKM(curLat, curLng, remaining[i].Latitude, remaining[i].Longitude)
			if d < bestDist {
				bestDist = d
				bestIdx = i
			}
		}
		chosen := remaining[bestIdx]
		selected = append(selected, chosen)
		curLat, curLng = chosen.Latitude, chosen.Longitude
		remaining = append(remaining[:bestIdx], remaining[bestIdx+1:]...)
	}

	// Step 2: 2-opt open-path improvement (depot fixed at start).
	pathDistance := func(order []models.TryAtHomeRouteStop) float64 {
		total := 0.0
		pLat, pLng := kajagudaLakeLatitude, kajagudaLakeLongitude
		for _, s := range order {
			total += haversineKM(pLat, pLng, s.Latitude, s.Longitude)
			pLat, pLng = s.Latitude, s.Longitude
		}
		return total
	}
	if len(selected) >= 3 {
		improved := true
		for improved {
			improved = false
			currentTotal := pathDistance(selected)
			for i := 0; i < len(selected)-1; i++ {
				for j := i + 1; j < len(selected); j++ {
					// Reverse segment [i..j]
					for l, r := i, j; l < r; l, r = l+1, r-1 {
						selected[l], selected[r] = selected[r], selected[l]
					}
					candidateTotal := pathDistance(selected)
					if candidateTotal+1e-9 < currentTotal {
						currentTotal = candidateTotal
						improved = true
					} else {
						// Revert
						for l, r := i, j; l < r; l, r = l+1, r-1 {
							selected[l], selected[r] = selected[r], selected[l]
						}
					}
				}
			}
		}
	}

	// Step 3: Compute leg distances, Maps links, and aggregate bag packing summary.
	type bagKey struct {
		productID, colour, size string
	}
	bagMap := map[bagKey]*models.TryAtHomeBagItem{}
	totalDist := 0.0
	pLat, pLng := kajagudaLakeLatitude, kajagudaLakeLongitude
	for i := range selected {
		leg := haversineKM(pLat, pLng, selected[i].Latitude, selected[i].Longitude)
		totalDist += leg
		selected[i].StopNumber = i + 1
		selected[i].DistanceFromPrevKM = math.Round(leg*100) / 100
		selected[i].MapsURL = GoogleMapsPinURL(selected[i].Latitude, selected[i].Longitude)
		pLat, pLng = selected[i].Latitude, selected[i].Longitude

		for _, it := range selected[i].Items {
			k := bagKey{productID: it.ProductID, colour: strings.ToLower(it.Colour), size: it.Size}
			if existing, ok := bagMap[k]; ok {
				existing.Count += it.Count
			} else {
				cp := it
				bagMap[k] = &cp
			}
		}
	}

	bagSummary := make([]models.TryAtHomeBagItem, 0, len(bagMap))
	for _, it := range bagMap {
		bagSummary = append(bagSummary, *it)
	}
	sort.Slice(bagSummary, func(i, j int) bool {
		if bagSummary[i].Name != bagSummary[j].Name {
			return bagSummary[i].Name < bagSummary[j].Name
		}
		if bagSummary[i].Size != bagSummary[j].Size {
			return bagSummary[i].Size < bagSummary[j].Size
		}
		return bagSummary[i].Colour < bagSummary[j].Colour
	})

	plan.StopCount = len(selected)
	plan.TotalDistanceKM = math.Round(totalDist*100) / 100
	plan.Stops = selected
	plan.BagSummary = bagSummary
	plan.MapsRouteURL = GoogleMapsRouteURL(kajagudaLakeLatitude, kajagudaLakeLongitude, selected)
	return plan
}

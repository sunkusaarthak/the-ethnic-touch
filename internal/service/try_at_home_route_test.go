package service

import (
	"strings"
	"testing"

	"ethnictouch/internal/models"
)

func TestOptimizeTryAtHomeRoute(t *testing.T) {
	candidates := []models.TryAtHomeRouteStop{
		{
			CheckoutID: "far",
			Latitude:   kajagudaLakeLatitude + 0.06,
			Longitude:  kajagudaLakeLongitude,
			Phone:      "9876543210",
			Items:      []models.TryAtHomeBagItem{{ProductID: "p1", Name: "Kurti A", Size: "M", Colour: "red", Count: 1}},
		},
		{
			CheckoutID: "near1",
			Latitude:   kajagudaLakeLatitude + 0.01,
			Longitude:  kajagudaLakeLongitude,
			Phone:      "9876543211",
			Items: []models.TryAtHomeBagItem{
				{ProductID: "p1", Name: "Kurti A", Size: "M", Colour: "red", Count: 1},
				{ProductID: "p2", Name: "Kurti B", Size: "S", Colour: "blue", Count: 1},
			},
		},
		{
			CheckoutID: "near2",
			Latitude:   kajagudaLakeLatitude + 0.02,
			Longitude:  kajagudaLakeLongitude + 0.005,
			Phone:      "9876543212",
			Items:      []models.TryAtHomeBagItem{{ProductID: "p1", Name: "Kurti A", Size: "M", Colour: "red", Count: 2}},
		},
	}

	plan := OptimizeTryAtHomeRoute(candidates, 2)
	if plan.StopCount != 2 {
		t.Fatalf("expected 2 stops, got %d", plan.StopCount)
	}
	if plan.Stops[0].CheckoutID != "near1" || plan.Stops[1].CheckoutID != "near2" {
		t.Fatalf("expected nearest 2 stops (near1 -> near2), got %s -> %s", plan.Stops[0].CheckoutID, plan.Stops[1].CheckoutID)
	}
	if !strings.Contains(plan.MapsRouteURL, "google.com/maps/dir/") || !strings.Contains(plan.MapsRouteURL, "waypoints=") {
		t.Fatalf("expected valid multi-stop maps URL, got %q", plan.MapsRouteURL)
	}
	if len(plan.BagSummary) != 2 {
		t.Fatalf("expected 2 distinct bag items, got %d", len(plan.BagSummary))
	}
	if plan.BagSummary[0].Name != "Kurti A" || plan.BagSummary[0].Count != 3 {
		t.Fatalf("expected Kurti A M count=3, got %+v", plan.BagSummary[0])
	}
}

package handlers

import (
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ethnictouch/internal/models"
)

func TestProductShare(t *testing.T) {
	svc := &mockProductService{products: []models.Product{
		{ID: "a", Name: "Floral <cotton>", Description: "Soft & light"},
		{ID: "b", Name: "Indigo", Fabric: "Pure Cotton", Category: "Straight Cut"},
	}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/share/product/{id}", NewOgHandler(svc).ProductShare("https://store.example"))
	for _, p := range svc.products {
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, httptest.NewRequest("GET", "https://api.example/api/share/product/"+p.ID, nil))
		for _, want := range []string{
			"https://store.example/product/" + p.ID,
			"https://api.example/api/og-image/" + p.ID + ".jpg",
			`property="og:title"`,
			`property="og:description"`,
			`property="og:image:type" content="image/jpeg"`,
			`property="og:image:width" content="1200"`,
			`property="og:image:height" content="630"`,
			`name="twitter:card"`,
		} {
			if res.Code != 200 || !strings.Contains(res.Body.String(), want) {
				t.Fatalf("%s missing %q: %s", p.ID, want, res.Body.String())
			}
		}
		if p.ID == "a" && (!strings.Contains(res.Body.String(), "Floral &lt;cotton&gt;") || !strings.Contains(res.Body.String(), "Soft &amp; light")) {
			t.Fatal("missing escaped product metadata")
		}
		if p.ID == "b" && !strings.Contains(res.Body.String(), "Pure Cotton Straight Cut") {
			t.Fatalf("expected fallback description for product without description, got: %s", res.Body.String())
		}
	}
	res := httptest.NewRecorder()
	mux.ServeHTTP(res, httptest.NewRequest("GET", "https://api.example/api/share/product/missing", nil))
	if res.Code != 404 {
		t.Fatal(res.Code)
	}
}

func TestShareImageUsesNeutralFallback(t *testing.T) {
	t.Chdir("../..")
	svc := &mockProductService{products: []models.Product{{ID: "missing-photo", ImageURL: "/images/absent-fixture.png"}}}
	res := httptest.NewRecorder()
	NewOgHandler(svc).HandleOgImage(res, httptest.NewRequest("GET", "/api/og-image/missing-photo.jpg", nil))
	cfg, err := jpeg.DecodeConfig(res.Body)
	if err != nil || res.Code != 200 || cfg.Width != 1200 || cfg.Height != 630 {
		t.Fatalf("preview dimensions %v, status %d, error %v", cfg, res.Code, err)
	}
}

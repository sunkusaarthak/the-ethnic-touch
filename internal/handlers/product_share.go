package handlers

import (
	"errors"
	"fmt"
	"html/template"
	"net/http"
	"net/url"
	"strings"

	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
)

var productSharePage = template.Must(template.New("share").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{.Title}} | The Ethnic Touch</title><link rel="canonical" href="{{.Product}}">
<meta name="description" content="{{.Description}}">
<meta property="og:type" content="product"><meta property="og:site_name" content="The Ethnic Touch"><meta property="og:locale" content="en_IN">
<meta property="og:url" content="{{.Share}}"><meta property="og:title" content="{{.Title}}">
<meta property="og:description" content="{{.Description}}"><meta property="og:image" content="{{.Image}}">
<meta property="og:image:type" content="image/jpeg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="{{.Title}}"><meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{{.Title}}"><meta name="twitter:description" content="{{.Description}}">
<meta name="twitter:image" content="{{.Image}}"><meta name="twitter:image:alt" content="{{.Title}}"></head>
<body><a id="product" href="{{.Product}}">View {{.Title}} at The Ethnic Touch</a>
<script>location.replace(document.getElementById('product').href)</script></body></html>`))

// ShareDescription builds a clean, bounded Open Graph summary for product link previews.
func ShareDescription(p *models.Product) string {
	if p == nil {
		return "Shop handcrafted 100% pure cotton Jaipur kurtis and ethnic wear at The Ethnic Touch."
	}
	cleaned := strings.Join(strings.Fields(p.Description), " ")
	if cleaned == "" {
		var traits []string
		for _, val := range []string{p.Color, p.Fabric, p.Category} {
			if t := strings.TrimSpace(val); t != "" {
				traits = append(traits, t)
			}
		}
		subject := strings.TrimSpace(p.Name)
		if len(traits) > 0 {
			subject = strings.Join(traits, " ")
		}
		if subject == "" {
			subject = "pure cotton ethnic wear"
		}
		if occ := strings.TrimSpace(p.Occasion); occ != "" {
			cleaned = fmt.Sprintf("Shop handcrafted %s from The Ethnic Touch — breathable elegance ideal for %s wear.", subject, strings.ToLower(occ))
		} else {
			cleaned = fmt.Sprintf("Shop handcrafted %s from The Ethnic Touch — comfortable, breathable ethnic wear crafted in Jaipur.", subject)
		}
	}
	return truncateShareText(cleaned, 200)
}

func truncateShareText(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	cut := limit - 1
	for i := cut; i > limit-35 && i > 0; i-- {
		if runes[i] == ' ' {
			cut = i
			break
		}
	}
	return strings.TrimRight(string(runes[:cut]), " ,;:-") + "…"
}

func (h *OgHandler) ProductShare(storefront string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := h.ProductService.GetProductByID(r.PathValue("id"))
		if err != nil && !errors.Is(err, repository.ErrProductNotFound) {
			http.Error(w, "Preview unavailable", http.StatusServiceUnavailable)
			return
		}
		if p == nil || errors.Is(err, repository.ErrProductNotFound) {
			http.NotFound(w, r)
			return
		}
		origin := url.URL{Scheme: "https", Host: r.Host}
		destination := storefront
		switch origin.Hostname() {
		case "localhost", "127.0.0.1", "::1":
			if r.TLS == nil {
				origin.Scheme = "http"
			}
			destination = "" // Follow the same frontend origin when Vite proxies /api.
		}
		serveProductShare(w, destination, origin.String(), p.ID, strings.Join(strings.Fields(p.Name), " "), ShareDescription(p))
	}
}

func serveProductShare(w http.ResponseWriter, storefront, origin, id, title, description string) {
	summary := truncateShareText(strings.Join(strings.Fields(description), " "), 200)
	pathID := url.PathEscape(id)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=300")
	productSharePage.Execute(w, struct{ Product, Share, Title, Description, Image string }{
		storefront + "/product/" + pathID, origin + "/api/share/product/" + pathID, title, summary, origin + "/api/og-image/" + pathID + ".jpg",
	})
}

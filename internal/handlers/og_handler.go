package handlers

import (
	"bytes"
	"context"
	"errors"
	_ "golang.org/x/image/webp"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"ethnictouch/internal/service"

	"github.com/fogleman/gg"
	"golang.org/x/image/draw"
)

type OgHandler struct {
	ProductService service.ProductService
}

func NewOgHandler(ps service.ProductService) *OgHandler {
	return &OgHandler{ProductService: ps}
}

func (h *OgHandler) HandleOgImage(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	idStr := strings.TrimPrefix(path, "/api/og-image/")
	idStr = strings.TrimSuffix(idStr, ".jpg")

	if idStr == "" {
		http.Error(w, "Invalid product ID", http.StatusBadRequest)
		return
	}

	product, err := h.ProductService.GetProductByID(idStr)
	if err != nil || product == nil {
		http.Error(w, "Product not found", http.StatusNotFound)
		return
	}

	img, err := loadProductImage(r.Context(), strings.TrimPrefix(product.ImageURL, "./"))
	if err != nil {
		img, err = gg.LoadImage(filepath.Join("frontend", "public", "favicon-512x512.png"))
		if err != nil {
			http.Error(w, "Preview unavailable", http.StatusServiceUnavailable)
			return
		}
	}

	const width, height = 1200, 630
	const padX, padY = 48, 26

	canvas := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(canvas, canvas.Bounds(), image.White, image.Point{}, draw.Src)

	bounds := img.Bounds()
	availW := float64(width - padX*2)
	availH := float64(height - padY*2)
	scale := min(availW/float64(bounds.Dx()), availH/float64(bounds.Dy()))
	wImg, hImg := max(1, int(float64(bounds.Dx())*scale)), max(1, int(float64(bounds.Dy())*scale))
	x := (width - wImg) / 2
	y := padY + (int(availH)-hImg)/2
	draw.ApproxBiLinear.Scale(canvas, image.Rect(x, y, x+wImg, y+hImg), img, bounds, draw.Over, nil)

	// Serve the preview JPEG
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400")
	jpeg.Encode(w, canvas, &jpeg.Options{Quality: 95})
}

func validProductImageSize(cfg image.Config) bool {
	const maxPixels = 12_000_000
	return cfg.Width > 0 && cfg.Width <= 4096 && cfg.Height > 0 && cfg.Height <= 8192 && cfg.Width <= maxPixels/cfg.Height
}

var productImageClient = &http.Client{
	Timeout:       8 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	Transport: &http.Transport{
		DialContext:     dialPublicProductImage,
		IdleConnTimeout: 30 * time.Second,
		MaxIdleConns:    16,
	},
}

func dialPublicProductImage(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	dialer := net.Dialer{Timeout: 3 * time.Second}
	carrierNAT := netip.MustParsePrefix("100.64.0.0/10")
	for _, ip := range addresses {
		ip = ip.Unmap()
		if !ip.IsGlobalUnicast() || ip.IsPrivate() || carrierNAT.Contains(ip) {
			continue
		}
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return conn, nil
		}
	}
	return nil, errors.New("could not connect to a public product image address")
}

func loadProductImage(ctx context.Context, source string) (image.Image, error) {
	const maxBytes = 10 << 20
	u, err := url.Parse(source)
	if err != nil {
		return nil, err
	}
	var reader io.ReadCloser
	if !u.IsAbs() && u.Host == "" {
		name, ok := strings.CutPrefix(strings.TrimPrefix(u.Path, "/"), "images/")
		if !ok || !validLocalImagePath(name) {
			return nil, errors.New("invalid product image path")
		}
		root, err := os.OpenRoot(filepath.Join("frontend", "public", "images"))
		if err != nil {
			return nil, err
		}
		defer root.Close()
		reader, err = root.Open(filepath.FromSlash(name))
		if err != nil {
			return nil, err
		}
	} else {
		configured, _ := url.Parse(os.Getenv("CF_R2_PUBLIC_URL"))
		host := strings.ToLower(u.Host)
		approved := host == "pub-b60b66ffc0d446b288328de25bf9a315.r2.dev" || host == "res.cloudinary.com" ||
			(configured != nil && host != "" && host == strings.ToLower(configured.Host))
		if !approved || u.Scheme != "https" || u.User != nil || u.Port() != "" {
			return nil, errors.New("unapproved product image host")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return nil, err
		}
		resp, err := productImageClient.Do(req)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return nil, errors.New("product image unavailable")
		}
		reader = resp.Body
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxBytes {
		return nil, errors.New("product image exceeds byte limit")
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || !validProductImageSize(cfg) {
		return nil, errors.New("invalid product image dimensions")
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	return img, err
}

func validLocalImagePath(name string) bool {
	return name != "." && filepath.IsLocal(filepath.FromSlash(name)) && !strings.Contains(name, "\\")
}

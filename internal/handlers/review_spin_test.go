package handlers

import (
	"bytes"
	"encoding/json"
	"ethnictouch/internal/middleware"
	"ethnictouch/internal/models"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type reviewCaptureProductSvc struct {
	mockProductService
	created *models.ProductReview
}

func (m *reviewCaptureProductSvc) CreateReview(rev *models.ProductReview) error {
	m.created = rev
	rev.ID = 42
	return nil
}

func TestHandleProductReviews_OptionalCommentAndRatingValidation(t *testing.T) {
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()

	http.DefaultTransport = &mockTransport{roundTripFunc: func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: 200,
			Body:       io.NopCloser(strings.NewReader(`{"users":[{"localId":"u1","email":"shopper@example.com","displayName":"Ananya","emailVerified":true}]}`)),
		}, nil
	}}

	svc := &reviewCaptureProductSvc{}
	handler := NewProductHandler(svc)

	req := httptest.NewRequest(http.MethodPost, "/api/products/p1/reviews", bytes.NewBufferString(`{"rating":5,"comment":"","fit":"true"}`))
	req.SetPathValue("id", "p1")
	req.Header.Set("Authorization", "Bearer fixture")
	w := httptest.NewRecorder()

	middleware.CustomerAuthMiddleware(http.HandlerFunc(handler.HandleProductReviews)).ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201 for rating without comment, got %d: %s", w.Code, w.Body.String())
	}
	if svc.created == nil || svc.created.Comment != "" || svc.created.Rating != 5 || svc.created.Fit != "true" {
		t.Fatalf("unexpected review saved: %+v", svc.created)
	}

	badReq := httptest.NewRequest(http.MethodPost, "/api/products/p1/reviews", bytes.NewBufferString(`{"rating":0,"comment":""}`))
	badReq.SetPathValue("id", "p1")
	badReq.Header.Set("Authorization", "Bearer fixture")
	badW := httptest.NewRecorder()
	middleware.CustomerAuthMiddleware(http.HandlerFunc(handler.HandleProductReviews)).ServeHTTP(badW, badReq)
	if badW.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for rating=0, got %d", badW.Code)
	}
}

func TestReviewSpinHandler_ValidatesPayloadAndVerification(t *testing.T) {
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()

	h := ReviewSpinHandler{}

	// 1. Unverified email rejected with 403
	http.DefaultTransport = &mockTransport{roundTripFunc: func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: 200,
			Body:       io.NopCloser(strings.NewReader(`{"users":[{"localId":"u1","email":"shopper@example.com","emailVerified":false}]}`)),
		}, nil
	}}
	req := httptest.NewRequest(http.MethodPost, "/api/orders/ORD-1/review", bytes.NewBufferString(`{"productId":"p1","rating":5}`))
	req.SetPathValue("id", "ORD-1")
	req.Header.Set("Authorization", "Bearer fixture")
	w := httptest.NewRecorder()
	middleware.CustomerAuthMiddleware(http.HandlerFunc(h.HandleSubmitOrderReview)).ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unverified user, got %d", w.Code)
	}

	// 2. Invalid fit rejected with 400
	http.DefaultTransport = &mockTransport{roundTripFunc: func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: 200,
			Body:       io.NopCloser(strings.NewReader(`{"users":[{"localId":"u1","email":"shopper@example.com","emailVerified":true}]}`)),
		}, nil
	}}
	badFitReq := httptest.NewRequest(http.MethodPost, "/api/orders/ORD-1/review", bytes.NewBufferString(`{"productId":"p1","rating":5,"fit":"oversized"}`))
	badFitReq.SetPathValue("id", "ORD-1")
	badFitReq.Header.Set("Authorization", "Bearer fixture")
	badFitW := httptest.NewRecorder()
	middleware.CustomerAuthMiddleware(http.HandlerFunc(h.HandleSubmitOrderReview)).ServeHTTP(badFitW, badFitReq)
	if badFitW.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid fit, got %d", badFitW.Code)
	}

	var errResp map[string]string
	_ = json.Unmarshal(badFitW.Body.Bytes(), &errResp)
	if errResp["error"] != "Invalid fit feedback" {
		t.Fatalf("unexpected error payload: %v", errResp)
	}
}

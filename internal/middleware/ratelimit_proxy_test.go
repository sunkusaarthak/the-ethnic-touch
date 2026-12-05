package middleware

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestRateLimiterTrustsOnlyConfiguredProxyChain(t *testing.T) {
	t.Setenv("TRUSTED_PROXY_CIDRS", "192.0.2.0/24")
	limiter := NewRateLimiter(5, time.Minute)
	request := httptest.NewRequest("GET", "/", nil)
	request.Header.Set("X-Forwarded-For", "198.51.100.1, 203.0.113.9, 192.0.2.42")
	request.Header.Set("X-Real-IP", "198.51.100.2")
	request.RemoteAddr = "203.0.113.10:8080"
	if got := limiter.getClientIP(request); got != "203.0.113.10" {
		t.Fatalf("untrusted peer resolved to %q", got)
	}
	request.RemoteAddr = "192.0.2.10:8080"
	if got := limiter.getClientIP(request); got != "203.0.113.9" {
		t.Fatalf("trusted proxy chain resolved to %q", got)
	}
}

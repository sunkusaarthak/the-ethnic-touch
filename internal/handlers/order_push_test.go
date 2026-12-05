package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOrderPushRejectsUntrustedEndpointsBeforeStorage(t *testing.T) {
	for _, endpoint := range []string{
		"https://example.com/fcm/send/token",
		"https://fcm.googleapis.com.example.com/fcm/send/token",
		"https://fcm.googleapis.com:8443/fcm/send/token",
		"http://fcm.googleapis.com/fcm/send/token",
	} {
		request := httptest.NewRequest(http.MethodPut, "/api/admin/order-push", strings.NewReader(`{"endpoint":"`+endpoint+`"}`))
		response := httptest.NewRecorder()
		OrderPush{PublicKey: "public", PrivateKey: "private"}.ServeHTTP(response, request)
		if response.Code != http.StatusBadRequest {
			t.Errorf("untrusted endpoint: got %d, want %d", response.Code, http.StatusBadRequest)
		}
	}
}

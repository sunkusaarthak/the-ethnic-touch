package handlers

import (
	"context"
	"crypto/ecdh"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"ethnictouch/internal/middleware"
	"github.com/SherClockHolmes/webpush-go"
)

type OrderPush struct {
	DB                                     *sql.DB
	Logger                                 *slog.Logger
	PublicKey, PrivateKey, SuperAdminEmail string
}

func (p OrderPush) enabled() bool { return p.PublicKey != "" && p.PrivateKey != "" }

func allowedPushEndpoint(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || u.Fragment != "" {
		return false
	}
	host := strings.ToLower(u.Host)
	switch host {
	case "fcm.googleapis.com":
		return strings.HasPrefix(u.Path, "/fcm/send/")
	case "updates.push.services.mozilla.com":
		return strings.HasPrefix(u.Path, "/wpush/")
	case "web.push.apple.com":
		return u.Path != ""
	default:
		return strings.HasSuffix(host, ".push.apple.com") || strings.HasSuffix(host, ".notify.windows.com")
	}
}

func (p OrderPush) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodGet {
		w.Header().Set("Content-Type", "application/json")
		key := ""
		if p.enabled() {
			key = p.PublicKey
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"publicKey": key})
		return
	}

	var sub webpush.Subscription
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&sub); err != nil || !allowedPushEndpoint(sub.Endpoint) {
		http.Error(w, "Invalid push subscription", http.StatusBadRequest)
		return
	}
	email, _ := r.Context().Value(middleware.EmailKey).(string)
	var err error
	if r.Method == http.MethodDelete {
		_, err = p.DB.ExecContext(r.Context(), "DELETE FROM admin_push_subscriptions WHERE endpoint=$1 AND email=$2", sub.Endpoint, email)
	} else {
		if !p.enabled() {
			http.Error(w, "Order notifications are unavailable", http.StatusServiceUnavailable)
			return
		}
		auth, authErr := base64.RawURLEncoding.DecodeString(sub.Keys.Auth)
		key, keyErr := base64.RawURLEncoding.DecodeString(sub.Keys.P256dh)
		_, curveErr := ecdh.P256().NewPublicKey(key)
		if authErr != nil || keyErr != nil || len(auth) != 16 || len(key) != 65 || curveErr != nil {
			http.Error(w, "Invalid push subscription keys", http.StatusBadRequest)
			return
		}
		_, err = p.DB.ExecContext(r.Context(), `INSERT INTO admin_push_subscriptions(endpoint,email,auth_key,client_key)
            VALUES ($1,$2,$3,$4) ON CONFLICT (endpoint) DO UPDATE SET email=EXCLUDED.email,
            auth_key=EXCLUDED.auth_key, client_key=EXCLUDED.client_key`, sub.Endpoint, email, sub.Keys.Auth, sub.Keys.P256dh)
	}
	if err != nil {
		p.Logger.Error("Could not update admin push subscription", "error", err)
		http.Error(w, "Could not update order notifications", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

var pushHTTPClient = &http.Client{
	Timeout:       5 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (p OrderPush) Notify(ctx context.Context, orderID string) error {
	if !p.enabled() {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	rows, err := p.DB.QueryContext(ctx, `SELECT s.endpoint,s.auth_key,s.client_key FROM admin_push_subscriptions s
        WHERE lower(s.email)=lower($1) OR EXISTS (
            SELECT 1 FROM admin_users u WHERE u.email=s.email AND u.role IN ('admin','employee'))`, p.SuperAdminEmail)
	if err != nil {
		return err
	}
	var subscriptions []webpush.Subscription
	for rows.Next() {
		var sub webpush.Subscription
		if err = rows.Scan(&sub.Endpoint, &sub.Keys.Auth, &sub.Keys.P256dh); err != nil {
			break
		}
		subscriptions = append(subscriptions, sub)
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	if err != nil {
		return err
	}

	payload, _ := json.Marshal(map[string]string{"orderId": orderID})
	var retryErr error
	for _, sub := range subscriptions {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !allowedPushEndpoint(sub.Endpoint) {
			continue
		}
		response, err := webpush.SendNotificationWithContext(ctx, payload, &sub, &webpush.Options{
			HTTPClient: pushHTTPClient, Subscriber: p.SuperAdminEmail,
			VAPIDPublicKey: p.PublicKey, VAPIDPrivateKey: p.PrivateKey, TTL: 3600,
		})
		if err != nil {
			// Transport errors can contain the private subscription URL.
			retryErr = errors.New("admin order push transport failed")
			continue
		}
		response.Body.Close()
		switch response.StatusCode {
		case http.StatusNotFound, http.StatusGone:
			if _, err := p.DB.ExecContext(ctx, "DELETE FROM admin_push_subscriptions WHERE endpoint=$1 AND auth_key=$2 AND client_key=$3", sub.Endpoint, sub.Keys.Auth, sub.Keys.P256dh); err != nil {
				p.Logger.Warn("Could not remove expired admin push subscription")
			}
		default:
			if response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500 {
				retryErr = errors.New("admin order push provider is temporarily unavailable")
			}
			if response.StatusCode >= 300 {
				p.Logger.Warn("Admin order push rejected", "status", response.StatusCode)
			}
		}
	}
	return retryErr
}

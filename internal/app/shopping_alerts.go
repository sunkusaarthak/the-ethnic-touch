package app

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/url"
	"strings"
	"time"

	"ethnictouch/internal/repository"
)

func runShoppingAlerts(ctx context.Context, logger *slog.Logger, store repository.ShoppingAlerts, siteURL string, send func(string, string, string, string, string) error) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		job, err := store.Claim(ctx)
		if err == nil {
			subject, body, target := "The Ethnic Touch drop is live", "A new collection is available at The Ethnic Touch.", siteURL+"/drop/"+url.PathEscape(job.Drop)
			if job.ProductID != "" {
				subject = "Your kurthi size is back in stock"
				body = "Size " + job.Size + " is back in stock at The Ethnic Touch."
				target = siteURL + "/product/" + url.PathEscape(job.ProductID) + "?size=" + url.QueryEscape(job.Size)
			}
			// The same request ID, subject and body are sent on every retry.
			sent := send(job.Email, subject, body, target, job.ID) == nil
			if !sent {
				logger.Warn("Shopping alert send failed", "alert_id", job.ID, "attempt", job.Attempts)
			}
			if err := store.Finish(ctx, job, sent); err != nil && ctx.Err() == nil {
				logger.Error("Could not finish shopping alert", "error", err)
			}
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) && ctx.Err() == nil {
			logger.Warn("Could not claim shopping alert", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func shoppingAlertSite(raw string) string {
	site, err := url.Parse(strings.TrimSpace(raw))
	if err == nil && site.Scheme == "https" && site.Hostname() != "" && site.User == nil && site.RawQuery == "" && site.Fragment == "" && (site.Path == "" || site.Path == "/") {
		return strings.TrimRight(site.String(), "/")
	}
	return "https://theethnictouch.com"
}

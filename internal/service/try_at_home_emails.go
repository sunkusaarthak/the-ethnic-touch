package service

import (
	"fmt"
	"html"
	"strings"
	"time"

	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
)

func SendTryAtHomeBookingConfirmation(emailSvc EmailService, baseURL string, req models.TryAtHomeRequestView) error {
	if emailSvc == nil || !emailSvc.IsConfigured() || strings.TrimSpace(req.CustomerEmail) == "" {
		return nil
	}
	if baseURL == "" {
		baseURL = "https://www.theethnictouch.com"
	}
	subject := fmt.Sprintf("Try at Home Confirmed — #%s", req.ID)
	htmlBody := renderTryAtHomeBookingConfirmationHTML(baseURL, req)
	textBody := renderTryAtHomeBookingConfirmationText(baseURL, req)
	return emailSvc.SendEmail(req.CustomerEmail, subject, htmlBody, textBody)
}

func renderTryAtHomeBookingConfirmationHTML(baseURL string, req models.TryAtHomeRequestView) string {
	ist := time.FixedZone("IST", 5*3600+30*60)
	name := strings.TrimSpace(req.ShippingName)
	if name == "" {
		name = "there"
	}
	safeName := html.EscapeString(name)
	safeBookingID := html.EscapeString(req.ID)
	ctaURL := strings.TrimRight(baseURL, "/") + "/profile/try-at-home"

	bookedDate := time.Now().In(ist).Format("02 Jan 2006, 03:04 PM IST")
	if req.SubmittedAt != nil {
		bookedDate = req.SubmittedAt.In(ist).Format("02 Jan 2006, 03:04 PM IST")
	}

	var itemsHTML strings.Builder
	var estTotalPaise int64
	for _, it := range req.Items {
		estTotalPaise += it.PricePaise
		imgCell := ""
		if img := strings.TrimSpace(it.ImageURL); strings.HasPrefix(strings.ToLower(img), "https://") || strings.HasPrefix(strings.ToLower(img), "http://") {
			imgCell = fmt.Sprintf(
				`<td style="padding:12px 12px 12px 0;border-bottom:1px solid #E6E0D9;width:54px;vertical-align:top;"><img src="%s" alt="" width="48" height="60" style="display:block;width:48px;height:60px;object-fit:cover;border-radius:4px;border:1px solid #E6E0D9;" /></td>`,
				html.EscapeString(img),
			)
		}
		meta := fmt.Sprintf("Size: %s", html.EscapeString(it.Size))
		if strings.TrimSpace(it.Colour) != "" {
			meta += fmt.Sprintf(" &middot; %s", html.EscapeString(it.Colour))
		}
		itemsHTML.WriteString(fmt.Sprintf(`
		<tr>
			%s
			<td style="padding:12px 8px 12px 0;border-bottom:1px solid #E6E0D9;vertical-align:top;">
				<div style="font-size:14px;font-weight:600;color:#2D2A26;line-height:1.35;">%s</div>
				<div style="font-size:12px;color:#6C6863;margin-top:3px;">%s &middot; Qty: 1</div>
			</td>
			<td style="padding:12px 0;border-bottom:1px solid #E6E0D9;vertical-align:top;text-align:right;white-space:nowrap;font-size:14px;font-weight:600;color:#2D2A26;">%s</td>
		</tr>`,
			imgCell,
			html.EscapeString(it.Name),
			meta,
			html.EscapeString(formatCurrency(float64(it.PricePaise)/100)),
		))
	}

	addrParts := []string{}
	for _, p := range []string{req.ShippingAddress, req.ShippingCity, req.ShippingState} {
		if strings.TrimSpace(p) != "" {
			addrParts = append(addrParts, html.EscapeString(strings.TrimSpace(p)))
		}
	}
	addrLine := strings.Join(addrParts, ", ")
	if strings.TrimSpace(req.ShippingZIPCode) != "" && addrLine != "" {
		addrLine += " - " + html.EscapeString(strings.TrimSpace(req.ShippingZIPCode))
	}
	if addrLine == "" {
		addrLine = "Pinned GPS Location"
	}

	phoneHTML := ""
	if strings.TrimSpace(req.ShippingPhone) != "" {
		phoneHTML = fmt.Sprintf(`<br/><strong>Phone:</strong> %s`, html.EscapeString(req.ShippingPhone))
	}
	mapsHTML := ""
	if req.ShippingLat != nil && req.ShippingLng != nil {
		mapsURL := GoogleMapsPinURL(*req.ShippingLat, *req.ShippingLng)
		mapsHTML = fmt.Sprintf(
			`<br/><a href="%s" style="color:#8C5835;text-decoration:underline;font-weight:600;">View Pinned Location on Google Maps</a>`,
			html.EscapeString(mapsURL),
		)
	}

	ticketLine := "1 Try-on ticket applied"
	if req.TicketID != nil && *req.TicketID > 0 {
		ticketLine = fmt.Sprintf("1 Try-on ticket applied (#%d)", *req.TicketID)
	}

	return fmt.Sprintf(`<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
	<meta name="x-apple-disable-message-reformatting">
	<title>Try at Home Confirmed - The Ethnic Touch</title>
	<link rel="preconnect" href="https://fonts.googleapis.com">
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
	<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Playfair+Display:ital,wght@0,500;0,600;0,700;1,500;1,600&display=swap" rel="stylesheet">
	<style>
		@media only screen and (max-width: 600px) {
			.email-body { padding: 10px !important; }
			.header-cell { padding: 10px 20px !important; }
			.footer-cell { padding: 18px 20px !important; }
			.content-cell { padding: 26px 20px !important; }
			.mail-heading { font-size: 28px !important; }
		}
	</style>
</head>
<body class="email-body" style="margin:0;padding:28px 12px;background-color:#FAF8F5;font-family:'Inter',Arial,sans-serif;color:#2D2A26;">
	<table role="presentation" align="center" width="100%%" cellpadding="0" cellspacing="0" style="width:100%%;max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E6E0D9;border-collapse:separate;">
		<tr>
			<td class="header-cell" style="padding:12px 36px;border-bottom:1px solid #E6E0D9;">
				<a href="https://www.theethnictouch.com" style="display:inline-block;color:#2D2A26;text-decoration:none;">
					<img src="https://www.theethnictouch.com/navbar-logo.png" alt="" width="60" style="display:inline-block;width:60px;height:auto;vertical-align:middle;border:0;" /><span style="display:inline-block;vertical-align:middle;border-left:1px solid #D4A373;padding-left:12px;font-family:'Playfair Display',Georgia,serif;font-size:17px;font-weight:500;font-style:italic;line-height:24px;">The Ethnic Touch</span>
				</a>
			</td>
		</tr>

		<tr>
			<td class="content-cell" style="padding:34px 36px;">
				<h1 class="mail-heading" style="font-family:'Playfair Display',Georgia,serif;font-size:32px;font-weight:600;color:#2D2A26;margin:0 0 8px;line-height:1.2;">
					Your Try at Home is confirmed
				</h1>
				<p style="font-size:12px;color:#6C6863;margin:0 0 18px;overflow-wrap:anywhere;">Booking #%s &middot; %s</p>
				<p style="font-size:15px;line-height:1.65;color:#2D2A26;margin:0 0 18px;">
					Hi %s, your free Try at Home booking has been received. We’ll pack the kurtis below and bring them to you — you’ll have <strong>48 hours after delivery</strong> to try them on and confirm all or just your favorites.
				</p>

				<p style="font-size:13px;color:#6C6863;line-height:1.5;margin:0 0 24px;">Try at Home Local Delivery &middot; %s</p>

				<h2 style="font-family:'Playfair Display',Georgia,serif;font-size:21px;font-weight:600;color:#2D2A26;margin:0;padding-bottom:10px;border-bottom:1px solid #E6E0D9;">Kurtis selected to try</h2>
				<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="width:100%%;border-collapse:collapse;">
					%s
				</table>

				<div style="margin:16px 0 24px;">
					<table role="presentation" width="100%%" cellpadding="0" cellspacing="0">
						<tr>
							<td style="padding:6px 0;font-size:13px;color:#787068;">Value if you keep all</td>
							<td style="padding:6px 0;font-size:13px;font-weight:600;color:#1E1A17;text-align:right;">%s</td>
						</tr>
						<tr>
							<td style="padding:6px 0;font-size:13px;color:#787068;">Try at Home Delivery</td>
							<td style="padding:6px 0;font-size:13px;font-weight:700;color:#2E6B48;text-align:right;">Complimentary</td>
						</tr>
						<tr>
							<td style="padding:6px 0;font-size:13px;color:#787068;">Booking Fee</td>
							<td style="padding:6px 0;font-size:13px;font-weight:600;color:#8C5835;text-align:right;">1 Try-on Ticket</td>
						</tr>
						<tr>
							<td colspan="2" style="padding:8px 0;"><div style="border-top:1px solid #E6E0D9;"></div></td>
						</tr>
						<tr>
							<td style="padding:6px 0;font-size:15px;font-weight:700;color:#1E1A17;">Total Due Today</td>
							<td style="padding:6px 0;font-size:18px;font-weight:700;color:#8C5835;text-align:right;">&#8377;0</td>
						</tr>
					</table>
				</div>

				<div style="background:#FAF8F5;border-radius:8px;padding:16px 18px;margin-bottom:22px;">
					<div style="font-size:11px;font-weight:700;color:#78451D;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">
						Delivery Destination
					</div>
					<div style="font-size:14.5px;font-weight:700;color:#1E1A17;margin-bottom:4px;">%s</div>
					<div style="font-size:13px;color:#5C554E;line-height:1.6;">
						%s%s%s
					</div>
				</div>

				<div style="text-align:center;margin:24px 0;">
					<a href="%s" style="display:inline-block;background:#8C5835;color:#FFFFFF;text-decoration:none;padding:12px 28px;border-radius:999px;font-weight:600;font-size:14px;">Manage Try at Home Booking</a>
				</div>

				<div style="border-top:1px solid #E6E0D9;padding-top:16px;margin-top:20px;">
					<div style="font-size:14px;font-weight:600;color:#2D2A26;">How it works</div>
					<div style="font-size:12.5px;color:#5C554E;line-height:1.65;margin-top:7px;">
						&bull; You have <strong>48 hours after handover</strong> to try your kurtis at home.<br/>
						&bull; Buy all or just your favorites — live prices and coupons apply at checkout.<br/>
						&bull; Changed your mind before dispatch? Cancel anytime to restore your Try-on ticket.<br/>
						&bull; Unselected kurtis can be returned by clicking <strong>Arrange Return</strong> on your Try at Home page.
					</div>
				</div>

				<div style="margin-top:22px;border-top:1px solid #E6E0D9;padding-top:18px;">
					<div style="font-size:13px;font-weight:700;color:#1E1A17;">Questions about your booking?</div>
					<div style="font-size:12px;color:#787068;margin-top:5px;line-height:1.6;">
						<a href="mailto:theethnictouchsupport@gmail.com" style="color:#8C5835;text-decoration:underline;">theethnictouchsupport@gmail.com</a><br/>
						<a href="https://wa.me/917674855289" style="color:#8C5835;text-decoration:underline;">+91 7674855289</a>
					</div>
				</div>
			</td>
		</tr>

		<tr>
			<td class="footer-cell" style="background:#FAF8F5;border-top:1px solid #E6E0D9;padding:18px 36px;font-size:12px;color:#6C6863;line-height:1.6;">
				The Ethnic Touch &middot; Hyderabad<br/>
				<a href="https://www.theethnictouch.com" style="color:#8C5835;text-decoration:underline;">theethnictouch.com</a>
			</td>
		</tr>
	</table>
</body>
</html>`,
		safeBookingID,
		html.EscapeString(bookedDate),
		safeName,
		html.EscapeString(ticketLine),
		itemsHTML.String(),
		html.EscapeString(formatCurrency(float64(estTotalPaise)/100)),
		safeName,
		addrLine,
		phoneHTML,
		mapsHTML,
		html.EscapeString(ctaURL),
	)
}

func renderTryAtHomeBookingConfirmationText(baseURL string, req models.TryAtHomeRequestView) string {
	name := strings.TrimSpace(req.ShippingName)
	if name == "" {
		name = "there"
	}
	ctaURL := strings.TrimRight(baseURL, "/") + "/profile/try-at-home"
	var sb strings.Builder
	sb.WriteString("THE ETHNIC TOUCH\n\n")
	sb.WriteString(fmt.Sprintf("Hi %s,\n\n", name))
	sb.WriteString(fmt.Sprintf("Your Try at Home booking #%s is confirmed (1 Try-on ticket used · ₹0 due today).\n\n", req.ID))
	sb.WriteString("KURTIS SELECTED TO TRY:\n")
	var estPaise int64
	for _, it := range req.Items {
		estPaise += it.PricePaise
		sb.WriteString(fmt.Sprintf("- %s (Size: %s", it.Name, it.Size))
		if strings.TrimSpace(it.Colour) != "" {
			sb.WriteString(fmt.Sprintf(", %s", it.Colour))
		}
		sb.WriteString(fmt.Sprintf(") — %s\n", formatCurrency(float64(it.PricePaise)/100)))
	}
	sb.WriteString(fmt.Sprintf("\nValue if you keep all: %s\n", formatCurrency(float64(estPaise)/100)))
	sb.WriteString("Try at Home Delivery: Complimentary\n")
	sb.WriteString("Total Due Today: ₹0\n\n")
	sb.WriteString("DELIVERY DESTINATION:\n")
	if req.ShippingAddress != "" {
		sb.WriteString(req.ShippingAddress + "\n")
	}
	if req.ShippingPhone != "" {
		sb.WriteString("Phone: " + req.ShippingPhone + "\n")
	}
	if req.ShippingLat != nil && req.ShippingLng != nil {
		sb.WriteString("Maps: " + GoogleMapsPinURL(*req.ShippingLat, *req.ShippingLng) + "\n")
	}
	sb.WriteString(fmt.Sprintf("\nManage or cancel your booking: %s\n\n", ctaURL))
	sb.WriteString("Support: theethnictouchsupport@gmail.com | +91 7674855289\n")
	sb.WriteString("https://www.theethnictouch.com\n")
	return sb.String()
}

func sendTryAtHome24hReminderEmail(emailSvc EmailService, baseURL string, rem repository.TryAtHomeItemReminder) error {
	if emailSvc == nil || !emailSvc.IsConfigured() || strings.TrimSpace(rem.Email) == "" {
		return nil
	}
	if baseURL == "" {
		baseURL = "https://www.theethnictouch.com"
	}
	ctaURL := strings.TrimRight(baseURL, "/") + "/profile/try-at-home"
	name := strings.TrimSpace(rem.FullName)
	if name == "" {
		name = "there"
	}
	deadline := rem.ExpiresAt.In(time.FixedZone("IST", 5*3600+30*60)).Format("02 Jan 2006, 03:04 PM IST")

	var rowsHTML strings.Builder
	var rowsText strings.Builder
	for _, it := range rem.Items {
		priceStr := formatCurrency(float64(it.PricePaise) / 100)
		rowsHTML.WriteString(fmt.Sprintf(
			`<tr><td style="padding:8px 0;border-bottom:1px solid #f0eae1;font-size:14px;color:#2d2a26;"><strong>%s</strong><br/><span style="font-size:12px;color:#787068;">Size: %s &bull; %s</span></td><td style="padding:8px 0;border-bottom:1px solid #f0eae1;font-size:14px;color:#8f5e36;text-align:right;font-weight:600;">%s</td></tr>`,
			html.EscapeString(it.Name),
			html.EscapeString(it.Size),
			html.EscapeString(it.Colour),
			html.EscapeString(priceStr),
		))
		rowsText.WriteString(fmt.Sprintf("- %s (Size: %s, %s) — %s\n", it.Name, it.Size, it.Colour, priceStr))
	}

	subject := "Tried these kurtis? Confirm your favorites before your 48h window ends"
	htmlBody := fmt.Sprintf(`<!DOCTYPE html>
<html><body style="font-family:Arial,sans-serif;background:#faf7f2;padding:24px;color:#2d2a26;">
  <div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e6d8c8;border-radius:12px;padding:28px;">
    <h2 style="margin:0 0 8px;color:#8f5e36;font-family:Georgia,serif;">The Ethnic Touch</h2>
    <p style="font-size:15px;line-height:1.6;">Hi %s,</p>
    <p style="font-size:14px;line-height:1.6;color:#5c5854;">You’ve had these kurtis at home for 24 hours — do you love any of them? You can buy all of them or just your favorites before <strong>%s</strong>.</p>
    <table style="width:100%%;border-collapse:collapse;margin:16px 0;">%s</table>
    <div style="text-align:center;margin:24px 0;">
      <a href="%s" style="display:inline-block;background:#8f5e36;color:#fff;text-decoration:none;padding:12px 28px;border-radius:999px;font-weight:600;font-size:14px;">Confirm or Return Items</a>
    </div>
    <p style="font-size:12px;color:#787068;line-height:1.5;">Any kurtis you choose not to keep can be returned by clicking "Arrange Return" on your Try at Home page.</p>
  </div>
</body></html>`, html.EscapeString(name), html.EscapeString(deadline), rowsHTML.String(), html.EscapeString(ctaURL))

	textBody := fmt.Sprintf(
		"Hi %s,\n\nYou've had these kurtis at home for 24 hours! Want to buy any of them before %s?\n\n%s\nConfirm or arrange a return here: %s\n\n— The Ethnic Touch",
		name, deadline, rowsText.String(), ctaURL,
	)
	return emailSvc.SendEmail(rem.Email, subject, htmlBody, textBody)
}

func sendTryOnTicketExpiryEmail(emailSvc EmailService, baseURL string, rem repository.TryOnTicketReminder) error {
	if emailSvc == nil || !emailSvc.IsConfigured() || strings.TrimSpace(rem.Email) == "" {
		return nil
	}
	if baseURL == "" {
		baseURL = "https://www.theethnictouch.com"
	}
	ctaURL := strings.TrimRight(baseURL, "/") + "/profile/try-at-home"
	name := strings.TrimSpace(rem.FullName)
	if name == "" {
		name = "there"
	}
	expiresStr := rem.ExpiresAt.In(time.FixedZone("IST", 5*3600+30*60)).Format("02 Jan 2006, 03:04 PM IST")
	subject := "Your free Try-on ticket is expiring soon!"
	htmlBody := fmt.Sprintf(`<!DOCTYPE html>
<html><body style="font-family:Arial,sans-serif;background:#faf7f2;padding:24px;color:#2d2a26;">
  <div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e6d8c8;border-radius:12px;padding:28px;">
    <h2 style="margin:0 0 8px;color:#8f5e36;font-family:Georgia,serif;">The Ethnic Touch</h2>
    <p style="font-size:15px;line-height:1.6;">Hi %s,</p>
    <p style="font-size:14px;line-height:1.6;color:#5c5854;">Friendly reminder: your free <strong>Try at Home ticket</strong> (good for trying up to 2 kurtis at home at ₹0) expires on <strong>%s</strong>.</p>
    <p style="font-size:14px;line-height:1.6;color:#5c5854;">Add up to 2 kurtis to your cart and select <strong>Try at Home</strong> at checkout before it expires!</p>
    <div style="text-align:center;margin:24px 0;">
      <a href="%s" style="display:inline-block;background:#8f5e36;color:#fff;text-decoration:none;padding:12px 28px;border-radius:999px;font-weight:600;font-size:14px;">Use My Try-on Ticket</a>
    </div>
  </div>
</body></html>`, html.EscapeString(name), html.EscapeString(expiresStr), html.EscapeString(ctaURL))

	textBody := fmt.Sprintf(
		"Hi %s,\n\nYour free Try at Home ticket (try up to 2 kurtis for ₹0) expires on %s.\nAdd kurtis to your cart and choose Try at Home at checkout before it expires.\n\nView your tickets: %s\n\n— The Ethnic Touch",
		name, expiresStr, ctaURL,
	)
	return emailSvc.SendEmail(rem.Email, subject, htmlBody, textBody)
}

package main

import (
	"context"
	"errors"
	"log"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/dank/rlapi"
)

// Stable diagnostics only; never expose an upstream error body.
type botFailure struct {
	code, action string
	delay        time.Duration
}

func recoveryPolicy(code string) botFailure {
	switch code {
	case "duplicate_login":
		return botFailure{code, "defer_duplicate", 180 * time.Second}
	case "rate_limited", "http_429":
		return botFailure{"rate_limited", "defer_rate", 120 * time.Second}
	case "credential_rejected":
		return botFailure{code, "defer_auth", 300 * time.Second}
	case "build_rejected", "invalid_identity", "invalid_device_identity", "invalid_token_identity":
		return botFailure{"configuration_rejected", "defer_config", 600 * time.Second}
	case "auth_ticket_rejected":
		return botFailure{code, "defer_network", 15 * time.Second}
	case "store_unavailable":
		return botFailure{code, "defer_store", 30 * time.Second}
	case "ownership_busy":
		return botFailure{code, "", 5 * time.Second}
	default:
		return botFailure{"connection_unavailable", "defer_network", 15 * time.Second}
	}
}
func epicBotFailure(err error) string {
	if err == nil {
		return "connection_unavailable"
	}
	if invalidRefresh(err) || strings.Contains(strings.ToLower(err.Error()), "invalid_device_auth") || strings.Contains(strings.ToLower(err.Error()), "device_auth_not_found") {
		return "credential_rejected"
	}
	if strings.Contains(err.Error(), "429") {
		return "rate_limited"
	}
	if errors.Is(err, errNightbotStore) {
		return "store_unavailable"
	}
	return "connection_unavailable"
}
func (b *nightbotBroker) fail(code string, l *botLease, uncertain bool) {
	f := recoveryPolicy(code)
	b.failure = f.code
	b.retry = time.Now().Add(f.delay)
	if uncertain && (os.Getenv("RLAPI_STANDALONE") == "true" || sharedNightbotMode()) {
		b.retry = b.retry.Add(120 * time.Second)
	}
	if l != nil {
		if os.Getenv("RLAPI_STANDALONE") == "true" || sharedNightbotMode() {
			_ = l.retire(f.action) // On failure, the existing lease expires safely.
		} else {
			l.finish(!uncertain)
		}
	}
	log.Printf("Nightbot recovery: cause=%s retry_in=%s", f.code, time.Until(b.retry).Round(time.Second))
}
func (b *nightbotBroker) reportUnavailable(w http.ResponseWriter) {
	seconds := int(math.Ceil(time.Until(b.retry).Seconds()))
	if seconds < 1 {
		seconds = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(seconds))
	msg := "Nightbot temporarily unavailable"
	if b.reauthRequired {
		msg = "Epic credential expired or revoked; relink required"
	}
	http.Error(w, msg, 503)
}

// Once per enabled standalone or shared process, try the saved credential without depending on
// public commands or an owner browser. This does not keep free Render awake.
// The normal idle timer drains the session; subsequent requests reconnect.
func (a *App) verifyNightbotStartup(ctx context.Context) {
	if (!a.standalone && !sharedNightbotMode()) || os.Getenv("NIGHTBOT_ENABLED") != "true" {
		return
	}
	if ctx.Err() != nil || a.stopping.Load() {
		return
	}
	state, err := readNightbotStoreStatus(ctx)
	if err != nil || state.Configured != 1 {
		return
	}
	if state.RetryAfter > 0 {
		timer := time.NewTimer(time.Duration(state.RetryAfter+1) * time.Second)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
	}
	bot.Lock()
	defer bot.Unlock()
	if ctx.Err() != nil || a.stopping.Load() {
		return
	}
	// Never block primary authentication for a startup diagnostic.
	if !a.mu.TryLock() {
		return
	}
	primary := a.nightbotPrimaryID()
	a.mu.Unlock()
	if !nbEpicID.MatchString(primary) || !bot.ready(primary) {
		return
	}
	if bot.credentialType == "primary" {
		return // The main API owns and recovers this connection.
	}
	defer bot.scheduleDrain()
	probe, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	stop := context.AfterFunc(bot.lease.ctx, cancel)
	defer stop()
	result, err := bot.session.rpc.GetCompetitiveSnapshot(probe, rlapi.NewPlayerID(rlapi.PlatformEpic, bot.session.accountID))
	if err != nil || result == nil || !bot.lease.check("renew") {
		bot.invalidate()
		log.Print("Nightbot startup diagnostic: live stats unavailable")
		return
	}
	if count, ok := verifiedDiagnosticPlaylists(result.Skills); ok {
		bot.lastVerified = time.Now()
		log.Printf("Nightbot startup diagnostic: verified_playlists=%d", count)
	} else {
		log.Print("Nightbot startup diagnostic: no verified playlists")
	}
}

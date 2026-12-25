package main

import (
	"context"

	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/dank/rlapi"
)

// Only one caller may rotate or use the dedicated connection at a time.
type nightbotBroker struct {
	sync.Mutex
	session        nightbotSession
	retry          time.Time
	directoryToken string
	lease          *botLease
	idle           *time.Timer
}

var bot nightbotBroker
var errBotDirectoryAuth = errors.New("Nightbot directory authorization expired")
var unavailable = errors.New("Nightbot provider unavailable")

type botIssuer interface {
	AuthenticateWithDeviceAuth(*rlapi.EpicDeviceAuth) (*rlapi.TokenResponse, error)
	GetExchangeCode(string) (string, error)
	ExchangeEOSToken(string) (*rlapi.EOSTokenResponse, error)
}

func issueBotCredentials(e botIssuer, d rlapi.EpicDeviceAuth, primary string) (nightbotAccountConfig, string, error) {
	var empty nightbotAccountConfig
	if !nbEpicID.MatchString(primary) || !nbEpicID.MatchString(d.AccountID) || strings.EqualFold(primary, d.AccountID) || d.DeviceID == "" || d.DeviceSecret == "" {
		return empty, "", errors.New("invalid_device_identity")
	}
	t, err := e.AuthenticateWithDeviceAuth(&d)
	if err != nil || t == nil || !strings.EqualFold(t.AccountID, d.AccountID) || t.AccessToken == "" {
		return empty, "", errors.New("device_authentication")
	}
	return exchangeBotAccess(e, t, d.AccountID, primary)
}

func exchangeBotAccess(e botIssuer, t *rlapi.TokenResponse, account, primary string) (nightbotAccountConfig, string, error) {
	var empty nightbotAccountConfig
	if t == nil || !nbEpicID.MatchString(primary) || !nbEpicID.MatchString(account) || strings.EqualFold(account, primary) || !strings.EqualFold(t.AccountID, account) || t.AccessToken == "" {
		return empty, "", errors.New("invalid_token_identity")
	}
	code, err := e.GetExchangeCode(t.AccessToken)
	if err != nil || code == "" {
		return empty, "", errors.New("exchange_code")
	}
	eos, err := e.ExchangeEOSToken(code)
	if err != nil || eos == nil || !strings.EqualFold(eos.AccountID, account) || eos.AccessToken == "" {
		return empty, "", errors.New("eos_exchange_or_identity")
	}
	end, err := time.Parse(time.RFC3339, eos.ExpiresAt)
	dirEnd, dirErr := time.Parse(time.RFC3339, t.ExpiresAt)
	if err != nil || dirErr != nil {
		return empty, "", errors.New("token_expiry_parse")
	}
	if dirEnd.Before(end) {
		end = dirEnd
	}
	cfg := nightbotAccountConfig{AccountID: account, AccessToken: eos.AccessToken, ExpiresAt: end}
	if validateNightbotSessionCredentials(cfg, primary) != nil {
		return empty, "", errors.New("token_expiry_validation")
	}
	return cfg, t.AccessToken, nil
}

func (b *nightbotBroker) invalidate() bool {
	released := true
	if b.idle != nil {
		b.idle.Stop()
		b.idle = nil
	}
	if b.lease != nil {
		clean := b.session.rpc != nil && b.session.rpc.Drain()
		released = b.lease.finish(clean)
		b.lease = nil
	}
	b.session.close()
	b.directoryToken = ""
	b.retry = time.Now().Add(time.Minute)
	return released
}

func (b *nightbotBroker) scheduleDrain() {
	if b.idle != nil {
		b.idle.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(45*time.Second, func() {
		b.Lock()
		defer b.Unlock()
		if b.idle == timer {
			b.invalidate()
			b.retry = time.Time{}
		}
	})
	b.idle = timer
}

func (b *nightbotBroker) ready(primary string) bool {
	if b.lease != nil {
		if b.lease.check("renew") && b.session.rpc.IsConnected() &&
			time.Now().Add(30*time.Second).Before(b.session.expiresAt) &&
			nbEpicID.MatchString(primary) && !strings.EqualFold(primary, b.session.accountID) {
			return true
		}
		b.invalidate()
		return false
	}
	if time.Now().Before(b.retry) {
		return false
	}
	l, err := acquireBotLease()
	if err != nil {
		return false
	}
	device, err := l.request("GET", "", nil)
	if err != nil || device == nil || !nbEpicID.MatchString(primary) || strings.EqualFold(primary, device.AccountID) {
		l.finish(true)
		return false
	}
	egs := rlapi.NewSessionEGS(l.ctx)
	var cfg nightbotAccountConfig
	var token string
	if device.RefreshToken != "" {
		var refreshed *rlapi.TokenResponse
		refreshed, err = egs.AuthenticateWithRefreshToken(device.RefreshToken)
		if err != nil || refreshed == nil || !strings.EqualFold(refreshed.AccountID, device.AccountID) || refreshed.RefreshToken == "" {
			err = errors.New("refresh_authentication")
		} else {
			rotated := &rlapi.EpicDeviceAuth{AccountID: device.AccountID, RefreshToken: refreshed.RefreshToken}
			if !l.check("renew") {
				return false
			}
			if _, err = l.request("POST", "", rotated); err == nil {
				var saved *rlapi.EpicDeviceAuth
				saved, err = l.request("GET", "", nil)
				if err == nil && (saved == nil || *saved != *rotated) {
					err = errNightbotStore
				}
			}
			if err == nil {
				cfg, token, err = exchangeBotAccess(egs, refreshed, device.AccountID, primary)
			}
		}
	} else {
		cfg, token, err = issueBotCredentials(egs, *device, primary)
	}
	if err != nil {
		log.Printf("Nightbot credential renewal failed: %s", err)
		l.finish(true)
		b.retry = time.Now().Add(time.Minute)
		return false
	}
	// Arm only immediately before opening the actual PsyNet connection.
	if !l.check("arm") {
		return false
	}
	if !l.check("renew") || b.session.connectContext(l.ctx, cfg, primary) != nil || !l.attach(b.session.rpc) {
		l.finish(false)
		b.session.close()
		b.retry = time.Now().Add(time.Minute)
		return false
	}
	b.lease = l
	b.directoryToken = token
	if !l.check("renew") {
		b.invalidate()
		return false
	}
	return true
}

func borrowBot(w http.ResponseWriter, a *App) (func(), bool) {
	busy := func() (func(), bool) {
		w.Header().Set("Retry-After", "2")
		http.Error(w, "Nightbot busy", 429)
		return nil, false
	}
	if a == nil || a.stopping.Load() {
		http.Error(w, "Nightbot disabled", 503)
		return nil, false
	}
	if !a.stats.mu.TryLock() {
		return busy()
	}
	active := a.stats.inFlight != nil
	a.stats.mu.Unlock()
	if active || !a.mu.TryLock() {
		return busy()
	}
	primary := a.nightbotPrimaryID()
	a.mu.Unlock()
	if !bot.TryLock() {
		return busy()
	}
	release, ok := acquireNightbotBudget(w)
	if !ok {
		bot.Unlock()
		return nil, false
	}
	done := func() {
		if bot.lease != nil {
			bot.scheduleDrain()
		}
		release()
		bot.Unlock()
	}
	if !bot.ready(primary) {
		done()
		http.Error(w, "Nightbot unavailable", 503)
		return nil, false
	}
	// Primary authentication can change while the separate connection is made.
	if !a.mu.TryLock() {
		bot.invalidate()
		done()
		return busy()
	}
	currentPrimary := a.nightbotPrimaryID()
	a.mu.Unlock()
	if a.stopping.Load() || bot.lease.ctx.Err() != nil || !strings.EqualFold(primary, currentPrimary) || strings.EqualFold(currentPrimary, bot.session.accountID) {
		bot.invalidate()
		done()
		http.Error(w, "Nightbot unavailable", 503)
		return nil, false
	}
	return done, true
}

func lookupEpic(ctx context.Context, transport http.RoundTripper, token, name string) (string, error) {
	if token == "" || name == "" || len(name) > 256 || strings.ContainsAny(name, "/\\?#\r\n") || name == "." || name == ".." {
		return "", unavailable
	}
	req, err := http.NewRequestWithContext(ctx, "GET", "https://account-public-service-prod.ol.epicgames.com/account/api/public/account/displayName/"+url.PathEscape(name), nil)
	if err != nil {
		return "", unavailable
	}
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := transport.RoundTrip(req)
	if err != nil {
		return "", unavailable
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized {
		return "", errBotDirectoryAuth
	}
	if res.StatusCode != 200 {
		return "", unavailable
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 8193))
	var account struct{ ID, DisplayName string }
	if err != nil || len(raw) > 8192 || json.Unmarshal(raw, &account) != nil || !nbEpicID.MatchString(account.ID) || !strings.EqualFold(account.DisplayName, name) {
		return "", unavailable
	}
	return account.ID, nil
}

package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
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
	deviceHash     [32]byte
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
		return empty, "", unavailable
	}
	t, err := e.AuthenticateWithDeviceAuth(&d)
	if err != nil || t == nil || !strings.EqualFold(t.AccountID, d.AccountID) || t.AccessToken == "" {
		return empty, "", unavailable
	}
	code, err := e.GetExchangeCode(t.AccessToken)
	if err != nil || code == "" {
		return empty, "", unavailable
	}
	eos, err := e.ExchangeEOSToken(code)
	if err != nil || eos == nil || !strings.EqualFold(eos.AccountID, d.AccountID) || eos.AccessToken == "" {
		return empty, "", unavailable
	}
	end, err := time.Parse(time.RFC3339, eos.ExpiresAt)
	dirEnd, dirErr := time.Parse(time.RFC3339, t.ExpiresAt)
	if err != nil || dirErr != nil {
		return empty, "", unavailable
	}
	if dirEnd.Before(end) {
		end = dirEnd
	}
	cfg := nightbotAccountConfig{AccountID: d.AccountID, AccessToken: eos.AccessToken, ExpiresAt: end}
	if validateNightbotSessionCredentials(cfg, primary) != nil {
		return empty, "", unavailable
	}
	return cfg, t.AccessToken, nil
}

func (b *nightbotBroker) invalidate() {
	b.session.close()
	b.directoryToken = ""
	b.deviceHash = [32]byte{}
	b.retry = time.Now().Add(time.Minute)
}

func (b *nightbotBroker) ready(primary string) bool {
	device, err := nightbotStore(http.MethodGet, nil)
	if err != nil || device == nil {
		b.invalidate()
		return false
	}
	id := device.AccountID
	hash := sha256.Sum256([]byte(device.AccountID + "\x00" + device.DeviceID + "\x00" + device.DeviceSecret))
	if b.session.usable(primary) && strings.EqualFold(id, b.session.accountID) && b.deviceHash == hash {
		return true
	}
	if time.Now().Before(b.retry) {
		return false
	}
	b.invalidate()
	cfg, token, err := issueBotCredentials(rlapi.NewEGS(), *device, primary)
	if err != nil || b.session.connect(cfg, primary) != nil {
		b.retry = time.Now().Add(time.Minute)
		return false
	}
	b.directoryToken = token
	b.deviceHash = hash
	b.retry = time.Time{}
	return true
}

func borrowBot(w http.ResponseWriter, a *App) (func(), bool) {
	busy := func() (func(), bool) {
		w.Header().Set("Retry-After", "2")
		http.Error(w, "Nightbot busy", 429)
		return nil, false
	}
	if a == nil {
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
	primary := a.accountID
	a.mu.Unlock()
	if !bot.TryLock() {
		return busy()
	}
	release, ok := acquireNightbotBudget(w)
	if !ok {
		bot.Unlock()
		return nil, false
	}
	done := func() { release(); bot.Unlock() }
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
	currentPrimary := a.accountID
	a.mu.Unlock()
	if !strings.EqualFold(primary, currentPrimary) || strings.EqualFold(currentPrimary, bot.session.accountID) {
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

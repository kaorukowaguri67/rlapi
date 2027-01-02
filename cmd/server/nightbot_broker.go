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
	session           nightbotSession
	retry             time.Time
	failure           string
	lastVerified      time.Time
	credentialType    string
	credentialAccount string
	reauthRequired    bool
	directoryToken    string
	lease             *botLease
	idle              *time.Timer
}

var bot nightbotBroker
var errBotDirectoryAuth = errors.New("Nightbot directory authorization expired")
var errBotDirectoryNotFound = errors.New("Nightbot directory player not found")
var errBotDirectoryBusy = errors.New("Nightbot directory rate limited")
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
		if err != nil {
			return empty, "", errors.New(epicBotFailure(err))
		}
		return empty, "", errors.New("invalid_identity")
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

// Persist the returned credential before using it. A lost write response is
// reconciled by reading the exact stored credential while the same fence owns it.
func persistBotCredential(l *botLease, credential *rlapi.EpicDeviceAuth) error {
	for attempt := 0; attempt < 3; attempt++ {
		if !l.check("renew") {
			return errNightbotStore
		}
		_, _ = l.request("POST", "", credential)
		saved, err := l.request("GET", "", nil)
		if err == nil && saved != nil && *saved == *credential {
			return nil
		}
	}
	return errNightbotStore
}

type botDeviceCreator interface {
	botIssuer
	CreateDeviceAuth(string, string) (*rlapi.EpicDeviceAuth, error)
}

func tryDurableNightbot(e botDeviceCreator, t *rlapi.TokenResponse, primary string) (*rlapi.EpicDeviceAuth, nightbotAccountConfig, string, error) {
	if t == nil || !nbEpicID.MatchString(primary) || !nbEpicID.MatchString(t.AccountID) || strings.EqualFold(t.AccountID, primary) || t.AccessToken == "" {
		return nil, nightbotAccountConfig{}, "", unavailable
	}
	d, err := e.CreateDeviceAuth(t.AccessToken, t.AccountID)
	if err != nil || d == nil || !strings.EqualFold(d.AccountID, t.AccountID) || !validStoredNightbotCredential(*d) || d.RefreshToken != "" {
		return nil, nightbotAccountConfig{}, "", unavailable
	}
	cfg, token, err := issueBotCredentials(e, *d, primary)
	if err != nil {
		return nil, nightbotAccountConfig{}, "", err
	}
	return d, cfg, token, nil
}

func (b *nightbotBroker) invalidate() bool {
	released := true
	if b.idle != nil {
		b.idle.Stop()
		b.idle = nil
	}
	if b.lease != nil {
		duplicate := b.session.rpc != nil && b.session.rpc.WasDuplicateLogin()
		clean := b.session.rpc != nil && b.session.rpc.Drain()
		if duplicate {
			b.fail("duplicate_login", b.lease, true)
			released = false
		} else if !clean {
			b.fail("connection_unavailable", b.lease, true)
			released = false
		} else {
			released = b.lease.finish(true)
		}
		b.lease = nil
	}
	b.session.close()
	b.directoryToken = ""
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
			if b.invalidate() {
				b.retry = time.Time{}
			}
		}
	})
	b.idle = timer
}

func (b *nightbotBroker) ready(primary string) bool {
	if !nbEpicID.MatchString(primary) {
		if b.lease != nil {
			b.invalidate()
		}
		return false
	}
	if b.lease != nil {
		if b.session.rpc != nil && b.session.rpc.IsConnected() && b.lease.check("renew") &&
			time.Now().Add(30*time.Second).Before(b.session.expiresAt) &&
			nbEpicID.MatchString(primary) && !strings.EqualFold(primary, b.session.accountID) {
			return true
		}
		b.invalidate()
		return false
	}
	if b.credentialType == "primary" && strings.EqualFold(b.credentialAccount, primary) {
		return true
	}
	if b.reauthRequired || time.Now().Before(b.retry) {
		return false
	}
	l, err := acquireBotLease()
	if err != nil {
		code := "store_unavailable"
		if errors.Is(err, errNightbotLeaseBusy) {
			code = "ownership_busy"
		}
		b.fail(code, nil, false)
		if code == "ownership_busy" {
			if state, e := readNightbotStoreStatus(context.Background()); e == nil && state.RetryAfter > 0 {
				b.retry = time.Now().Add(time.Duration(state.RetryAfter) * time.Second)
			}
		}
		return false
	}
	device, err := l.request("GET", "", nil)
	if err != nil || device == nil || !nbEpicID.MatchString(primary) || (strings.EqualFold(primary, device.AccountID) != device.NightbotUsePrimary) {
		if err == nil && device == nil {
			l.finish(true)
			b.failure = "unlinked"
			b.retry = time.Now().Add(30 * time.Second)
		} else {
			b.fail("store_unavailable", l, false)
		}
		return false
	}
	b.credentialAccount = device.AccountID
	if device.NightbotUsePrimary {
		if !l.finish(true) {
			b.fail("store_unavailable", nil, false)
			return false
		}
		b.credentialType = "primary"
		b.failure = ""
		b.retry = time.Time{}
		return true
	}
	b.credentialType = "device"
	if device.RefreshToken != "" {
		b.credentialType = "refresh"
	}
	egs := rlapi.NewSessionEGS(l.ctx)
	var cfg nightbotAccountConfig
	var token string
	if device.EOSRefreshToken != "" {
		b.credentialType = "eos_refresh"
		var refreshed *rlapi.EOSTokenResponse
		refreshed, err = egs.RefreshEOSToken(device.EOSRefreshToken)
		if err != nil {
			if invalidRefresh(err) {
				b.reauthRequired = true
			}
			err = errors.New(epicBotFailure(err))
		} else {
			cfg, err = verifiedNightbotEOS(refreshed, device.AccountID, primary)
			if err == nil {
				rotated := &rlapi.EpicDeviceAuth{AccountID: device.AccountID, EOSRefreshToken: refreshed.RefreshToken}
				err = persistBotCredential(l, rotated)
				token = refreshed.AccessToken
			}
		}
	} else if device.RefreshToken != "" {
		var refreshed *rlapi.TokenResponse
		refreshed, err = egs.AuthenticateWithRefreshToken(device.RefreshToken)
		if err != nil || refreshed == nil || !strings.EqualFold(refreshed.AccountID, device.AccountID) || refreshed.RefreshToken == "" {
			if err != nil && invalidRefresh(err) {
				b.reauthRequired = true
				log.Print("Nightbot saved refresh credential rejected by Epic; relink required")
			}
			err = errors.New(epicBotFailure(err))
		} else {
			// Keep the fresh refresh token before an optional device-auth
			// upgrade. A rejected device creation must never destroy working auth.
			attemptDevice := !device.NightbotDeviceAttempted
			rotated := &rlapi.EpicDeviceAuth{AccountID: device.AccountID, RefreshToken: refreshed.RefreshToken, NightbotDeviceAttempted: true}
			err = persistBotCredential(l, rotated)
			if err == nil && attemptDevice {
				durable, deviceCfg, deviceToken, deviceErr := tryDurableNightbot(egs, refreshed, primary)
				if deviceErr == nil {
					err = persistBotCredential(l, durable)
					if err == nil {
						cfg, token = deviceCfg, deviceToken
						b.credentialType = "device"
						log.Print("Nightbot persistent device authentication verified and saved")
					}
				} else {
					log.Print("Nightbot persistent device auth unavailable; retained refreshed credential")
				}
			}
			if err == nil && cfg.AccessToken == "" {
				cfg, token, err = exchangeBotAccess(egs, refreshed, device.AccountID, primary)
			}
		}
	} else {
		cfg, token, err = issueBotCredentials(egs, *device, primary)
	}
	if err != nil {
		code := err.Error()
		if errors.Is(err, errNightbotStore) {
			code = "store_unavailable"
		}
		if code == "credential_rejected" {
			b.reauthRequired = true
		}
		b.fail(code, l, false)
		return false
	}
	// Arm only immediately before opening the actual PsyNet connection.
	if !l.check("arm") {
		return false
	}
	if !l.check("renew") {
		return false
	}
	connectErr := b.session.connectContext(l.ctx, cfg, primary)
	if connectErr != nil || !l.attach(b.session.rpc) {
		b.session.close()
		b.fail(rlapi.PsyNetFailureCode(connectErr), l, true)
		return false
	}
	b.lease = l
	b.directoryToken = token
	b.failure = ""
	b.retry = time.Time{}
	if !l.check("renew") {
		b.invalidate()
		return false
	}
	return true
}

// A borrowed connection never owns the main API session. Its caller holds
// App.mu in shared mode, which serializes access with the main stats collector.
type botConnection struct {
	rpc                       *rlapi.PsyNetRPC
	accountID, directoryToken string
	ctx                       context.Context
	lease                     *botLease
}

func (c botConnection) valid() bool {
	return c.rpc != nil && c.rpc.IsConnected() && (c.lease == nil || c.lease.check("renew"))
}

func (c botConnection) invalidate() {
	if c.lease != nil {
		bot.invalidate()
	}
}

func borrowBot(w http.ResponseWriter, a *App) (botConnection, func(), bool) {
	busy := func() (botConnection, func(), bool) {
		w.Header().Set("Retry-After", "2")
		http.Error(w, "Nightbot busy", 429)
		return botConnection{}, nil, false
	}
	if a == nil || a.stopping.Load() {
		http.Error(w, "Nightbot disabled", 503)
		return botConnection{}, nil, false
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
		return botConnection{}, nil, false
	}
	done := func() {
		if bot.lease != nil {
			bot.scheduleDrain()
		}
		release()
		bot.Unlock()
	}
	if !bot.ready(primary) {
		bot.reportUnavailable(w)
		done()
		return botConnection{}, nil, false
	}
	if !a.mu.TryLock() {
		bot.invalidate()
		done()
		return busy()
	}
	currentPrimary := a.nightbotPrimaryID()
	if bot.credentialType == "primary" {
		if a.standalone || a.stopping.Load() || !strings.EqualFold(primary, currentPrimary) ||
			!strings.EqualFold(a.accountID, primary) || a.rpc == nil || !a.rpc.IsConnected() ||
			a.accessToken == "" || !time.Now().Add(30*time.Second).Before(a.expiresAt) {
			a.mu.Unlock()
			done()
			http.Error(w, "Main API session unavailable", 503)
			return botConnection{}, nil, false
		}
		conn := botConnection{rpc: a.rpc, accountID: a.accountID, directoryToken: a.accessToken, ctx: context.Background()}
		return conn, func() { a.mu.Unlock(); done() }, true
	}
	a.mu.Unlock()
	if a.stopping.Load() || bot.lease == nil || bot.lease.ctx.Err() != nil || !strings.EqualFold(primary, currentPrimary) || strings.EqualFold(currentPrimary, bot.session.accountID) {
		bot.invalidate()
		done()
		http.Error(w, "Nightbot unavailable", 503)
		return botConnection{}, nil, false
	}
	return botConnection{rpc: bot.session.rpc, accountID: bot.session.accountID, directoryToken: bot.directoryToken, ctx: bot.lease.ctx, lease: bot.lease}, done, true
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
	if res.StatusCode != http.StatusOK {
		log.Printf("Nightbot Epic directory lookup: status=%d", res.StatusCode)
		switch res.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			return "", errBotDirectoryAuth
		case http.StatusNotFound:
			return "", errBotDirectoryNotFound
		case http.StatusTooManyRequests:
			return "", errBotDirectoryBusy
		default:
			return "", unavailable
		}
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 8193))
	var account struct{ ID, DisplayName string }
	if err != nil || len(raw) > 8192 || json.Unmarshal(raw, &account) != nil || !nbEpicID.MatchString(account.ID) || !strings.EqualFold(account.DisplayName, name) {
		return "", unavailable
	}
	return account.ID, nil
}

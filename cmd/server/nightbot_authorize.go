package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/dank/rlapi"
)

// A duplicate or malformed competitive record must not be advertised as
// verified; a connected socket alone is not a verified stats response.
func verifiedDiagnosticPlaylists(skills []rlapi.Skill) (int, bool) {
	seen := make(map[int]bool, 3)
	for _, skill := range skills {
		if skill.Playlist != 10 && skill.Playlist != 11 && skill.Playlist != 13 {
			continue
		}
		if seen[skill.Playlist] || math.IsNaN(skill.MMR) || math.IsInf(skill.MMR, 0) || skill.MMR < 0 || skill.MMR > 100000 {
			return 0, false
		}
		seen[skill.Playlist] = true
	}
	return len(seen), len(seen) > 0
}

type nightbotAuthorizationState struct {
	sync.Mutex
	nonce      string
	expires    time.Time
	generation uint64
	pending    *nightbotAccountPreview
	device     *nightbotDeviceFlow
}

type nightbotAccountPreview struct {
	token   rlapi.TokenResponse
	eos     *rlapi.EOSTokenResponse
	primary string
	expiry  time.Time
}

var nightbotAuthorization nightbotAuthorizationState

func newNightbotNonce() (string, error) {
	var nonce [32]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(nonce[:]), nil
}

func (s *nightbotAuthorizationState) reset(nonce string) {
	s.Lock()
	defer s.Unlock()
	s.generation++
	if s.device != nil {
		s.device.cancel()
		s.device = nil
	}
	s.pending = nil
	s.nonce = nonce
	s.expires = time.Now().Add(5 * time.Minute)
}

func (s *nightbotAuthorizationState) consume(nonce, action string) (uint64, *nightbotAccountPreview, bool) {
	s.Lock()
	defer s.Unlock()
	if s.nonce == "" || !time.Now().Before(s.expires) || subtle.ConstantTimeCompare([]byte(nonce), []byte(s.nonce)) != 1 {
		return 0, nil, false
	}
	if (s.pending != nil && action != "confirm" && action != "cancel") ||
		(s.pending == nil && (action == "confirm" || action == "cancel")) {
		return 0, nil, false
	}
	s.generation++
	if s.device != nil {
		s.device.cancel()
		s.device = nil
	}
	pending := s.pending
	s.pending = nil
	s.nonce = ""
	return s.generation, pending, true
}

func (s *nightbotAuthorizationState) preview(generation uint64, nonce string, pending *nightbotAccountPreview, expiry time.Time) bool {
	s.Lock()
	defer s.Unlock()
	if s.generation != generation || !time.Now().Before(expiry) {
		return false
	}
	s.pending = pending
	s.nonce = nonce
	s.expires = expiry
	time.AfterFunc(time.Until(expiry), func() {
		s.Lock()
		defer s.Unlock()
		if s.generation == generation && s.pending != nil {
			s.pending = nil
			s.nonce = ""
		}
	})
	return true
}

func verifiedNightbotPreview(token *rlapi.TokenResponse, primary string, now time.Time) (*nightbotAccountPreview, time.Time, int) {
	if !nbEpicID.MatchString(primary) {
		return nil, now, 503
	}
	if token == nil || !nbEpicID.MatchString(token.AccountID) || token.AccessToken == "" {
		return nil, now, 422
	}
	if strings.EqualFold(primary, token.AccountID) {
		return nil, now, 409
	}
	expiry := now.Add(2 * time.Minute)
	if token.ExpiresAt != "" {
		end, err := time.Parse(time.RFC3339, token.ExpiresAt)
		if err != nil || !now.Before(end) {
			return nil, now, 422
		}
		if end.Before(expiry) {
			expiry = end
		}
	} else if token.ExpiresIn <= 0 {
		return nil, now, 422
	} else if token.ExpiresIn < 120 {
		expiry = now.Add(time.Duration(token.ExpiresIn) * time.Second)
	}
	// Retain credentials only in the expiring, owner-only confirmation state.
	return &nightbotAccountPreview{
		token:   rlapi.TokenResponse{AccountID: token.AccountID, AccessToken: token.AccessToken, RefreshToken: token.RefreshToken, ExpiresAt: token.ExpiresAt, ExpiresIn: token.ExpiresIn, DisplayName: token.DisplayName},
		primary: primary,
		expiry:  expiry,
	}, expiry, 200
}

type nightbotProvisioner interface {
	AuthenticateWithCode(string) (*rlapi.TokenResponse, error)
	CreateDeviceAuth(string, string) (*rlapi.EpicDeviceAuth, error)
	botIssuer
}

func provisionNightbot(egs nightbotProvisioner, code, primary string) (*rlapi.EpicDeviceAuth, error) {
	if !nbEpicID.MatchString(primary) {
		return nil, unavailable
	}
	token, err := egs.AuthenticateWithCode(code)
	if err != nil {
		return nil, unavailable
	}
	return provisionVerifiedNightbot(egs, token, primary)
}

func provisionVerifiedNightbot(egs nightbotProvisioner, token *rlapi.TokenResponse, primary string) (*rlapi.EpicDeviceAuth, error) {
	if !nbEpicID.MatchString(primary) || token == nil || !nbEpicID.MatchString(token.AccountID) || token.AccessToken == "" || strings.EqualFold(primary, token.AccountID) {
		return nil, unavailable
	}
	device, err := egs.CreateDeviceAuth(token.AccessToken, token.AccountID)
	if err != nil || device == nil || !strings.EqualFold(device.AccountID, token.AccountID) {
		kind := "device_creation_or_identity"
		if err != nil {
			msg := err.Error()
			switch {
			case strings.HasPrefix(msg, "device auth creation failed: 401"):
				kind = "device_creation_unauthorized"
			case strings.HasPrefix(msg, "device auth creation failed: 403"):
				kind = "device_creation_forbidden"
			case strings.HasPrefix(msg, "device auth creation failed: 429"):
				kind = "device_creation_rate_limited"
			case strings.Contains(msg, "mismatched device account identity"):
				kind = "device_identity_mismatch"
			case strings.Contains(msg, "incomplete device credentials"):
				kind = "device_credentials_incomplete"
			case strings.HasPrefix(msg, "device auth creation failed:"):
				kind = "device_creation_provider_rejected"
			case strings.HasPrefix(msg, "device auth request failed:"):
				kind = "device_creation_transport"
			}
		}
		log.Printf("Nightbot provisioning failed: %s", kind)
		return nil, unavailable
	}
	if _, _, err = issueBotCredentials(egs, *device, primary); err != nil {
		log.Printf("Nightbot provisioning failed: %s", err)
		return nil, unavailable
	}
	return device, nil
}

func registerNightbotAuthorization(mux *http.ServeMux, app *App) {
	handler := adminOnly(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			if r.URL.Query().Get("device") == "1" {
				json.NewEncoder(w).Encode(nightbotAuthorization.deviceSnapshot())
				return
			}
			value, err := newNightbotNonce()
			if err != nil {
				http.Error(w, "Unavailable", 503)
				return
			}
			nightbotAuthorization.reset(value)
			if app.standalone || sharedNightbotMode() {
				state, err := readNightbotStoreStatus(r.Context())
				if err != nil {
					http.Error(w, "Credential store unavailable", 503)
					return
				}
				data := map[string]any{"nonce": value, "authorization_url": rlapi.NewEGS().GetAuthURL(), "store": state, "can_use_primary": !app.standalone}
				status := "unlinked"
				if state.Configured == 1 {
					status = "linked"
				}
				if state.RetryAfter > 0 {
					status = "recovering"
				}
				if bot.TryLock() {
					if state.Configured == 1 && bot.lease != nil && bot.lease.ctx.Err() == nil && bot.session.rpc != nil && bot.session.rpc.IsConnected() {
						status = "connected"
					}
					if bot.reauthRequired {
						status = "reauthorization_required"
					}
					data["failure"] = bot.failure
					data["retry_at"] = bot.retry
					data["last_verified"] = bot.lastVerified
					data["credential_type"] = bot.credentialType
					data["account_id"] = bot.credentialAccount
					bot.Unlock()
				}
				data["status"] = status
				json.NewEncoder(w).Encode(data)
				return
			}
			bot.Lock()
			l := bot.lease
			connected := l != nil
			if connected {
				if !l.check("renew") || !bot.session.rpc.IsConnected() {
					err = unavailable
				}
			} else {
				l, err = acquireBotLease()
			}
			var device *rlapi.EpicDeviceAuth
			if err == nil {
				device, err = l.request("GET", "", nil)
			}
			if connected && (err != nil || device == nil) {
				bot.invalidate()
				err = unavailable
			}
			if !connected && l != nil && !l.finish(true) {
				err = unavailable
			}
			reauth := bot.reauthRequired
			failure, retry, lastVerified := bot.failure, bot.retry, bot.lastVerified
			bot.Unlock()
			if err != nil {
				state, statusErr := readNightbotStoreStatus(r.Context())
				if statusErr == nil && (state.Armed == 1 || state.Remaining > 0) {
					status := "lease_busy"
					if state.Armed == 1 && state.Remaining == 0 {
						status = "recovery_required"
						if state.Automatic == 1 {
							status = "recovering"
						}
					}
					json.NewEncoder(w).Encode(map[string]any{"status": status, "nonce": value, "authorization_url": rlapi.NewEGS().GetAuthURL(), "store": state, "can_use_primary": !app.standalone, "failure": failure, "last_verified": lastVerified})
					return
				}
				http.Error(w, "Credential store unavailable", 503)
				return
			}
			status := "unlinked"
			if device != nil {
				status = "linked"
			}
			if connected {
				status = "connected"
			}
			if reauth {
				status = "reauthorization_required"
			}
			data := map[string]any{"status": status, "nonce": value, "authorization_url": rlapi.NewEGS().GetAuthURL(), "failure": failure, "last_verified": lastVerified, "retry_at": retry}
			if device != nil {
				data["account_id"] = device.AccountID
				data["credential_type"] = "device"
				if device.NightbotUsePrimary {
					data["credential_type"] = "primary"
				}
				if device.RefreshToken != "" {
					data["credential_type"] = "refresh"
				}
				if device.EOSRefreshToken != "" {
					data["credential_type"] = "eos_refresh"
				}
			}
			json.NewEncoder(w).Encode(data)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", 405)
			return
		}
		origin, err := url.Parse(r.Header.Get("Origin"))
		if err != nil || origin.Scheme != "https" || !strings.EqualFold(origin.Host, r.Host) || origin.Path != "" || origin.RawQuery != "" || origin.Fragment != "" || r.Header.Get("Content-Type") != "application/json" {
			http.Error(w, "Forbidden", 403)
			return
		}
		var input struct {
			Nonce  string `json:"nonce"`
			Action string `json:"action"`
			Code   string `json:"code"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
		dec.DisallowUnknownFields()
		if dec.Decode(&input) != nil {
			http.Error(w, "Invalid request", 400)
			return
		}
		var extra any
		if dec.Decode(&extra) != io.EOF {
			http.Error(w, "Invalid request", 400)
			return
		}
		switch input.Action {
		case "preview":
			if len(input.Code) < 8 || len(input.Code) > 512 || strings.ContainsAny(input.Code, "\r\n") {
				http.Error(w, "Invalid request", 400)
				return
			}
		case "confirm", "cancel", "disconnect", "test", "device_start", "device_cancel", "use_primary":
			if input.Code != "" {
				http.Error(w, "Invalid request", 400)
				return
			}
		default:
			http.Error(w, "Invalid request", 400)
			return
		}
		if input.Action == "device_cancel" {
			if !nightbotAuthorization.cancelDevice(input.Nonce) {
				http.Error(w, "Authorization expired", 403)
				return
			}
			json.NewEncoder(w).Encode(map[string]string{"status": "cancelled"})
			return
		}
		generation, pending, valid := nightbotAuthorization.consume(input.Nonce, input.Action)
		if !valid || app.stopping.Load() {
			http.Error(w, "Authorization expired", 403)
			return
		}
		if input.Action == "device_start" {
			app.startNightbotDevice(w, r, generation)
			return
		}
		if input.Action == "cancel" {
			json.NewEncoder(w).Encode(map[string]string{"status": "cancelled"})
			return
		}
		if input.Action == "test" {
			conn, release, ok := borrowBot(w, app)
			if !ok {
				return
			}
			defer release()
			ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
			defer cancel()
			stop := context.AfterFunc(conn.ctx, cancel)
			defer stop()
			result, err := conn.rpc.GetCompetitiveSnapshot(ctx, rlapi.NewPlayerID(rlapi.PlatformEpic, conn.accountID))
			if err != nil || result == nil || !conn.valid() {
				conn.invalidate()
				http.Error(w, "Live stats unavailable", 503)
				return
			}
			count, verified := verifiedDiagnosticPlaylists(result.Skills)
			if !verified {
				http.Error(w, "Connected; no valid competitive playlist evidence", 503)
				return
			}
			bot.lastVerified = time.Now()
			log.Printf("Nightbot live diagnostic: verified_playlists=%d session_reused=true", count)
			json.NewEncoder(w).Encode(map[string]any{"status": "verified", "verified_playlists": count, "session_reused": true})
			return
		}
		var token *rlapi.TokenResponse
		var primary string
		if input.Action == "preview" || input.Action == "confirm" || input.Action == "use_primary" {
			app.mu.Lock()
			primary = app.nightbotPrimaryID()
			app.mu.Unlock()
			if !nbEpicID.MatchString(primary) {
				http.Error(w, "Primary identity unavailable", 503)
				return
			}
		}
		if input.Action == "preview" {
			token, err = rlapi.NewSessionEGS(r.Context()).AuthenticateWithCode(input.Code)
			if err != nil {
				// Log only a fixed classification, never the authorization code or raw error.
				kind := "transport_or_response"
				msg := err.Error()
				switch {
				case strings.Contains(msg, "authorization_code") || strings.Contains(msg, "invalid_grant"):
					kind = "code_rejected"
				case strings.Contains(msg, "invalid_client"):
					kind = "client_rejected"
				case strings.HasPrefix(msg, "authentication failed: 429"):
					kind = "rate_limited"
				case strings.HasPrefix(msg, "authentication failed:"):
					kind = "provider_rejected"
				}
				log.Printf("Nightbot Epic authorization exchange failed: %s", kind)
				http.Error(w, "Authorization failed", 422)
				return
			}
			candidate, expiry, code := verifiedNightbotPreview(token, primary, time.Now())
			if code != 200 {
				http.Error(w, "Account verification failed", code)
				return
			}
			nonce, err := newNightbotNonce()
			if err != nil || !nightbotAuthorization.preview(generation, nonce, candidate, expiry) {
				http.Error(w, "Authorization expired", 403)
				return
			}
			json.NewEncoder(w).Encode(map[string]string{
				"status":       "confirmation_required",
				"nonce":        nonce,
				"account_id":   candidate.token.AccountID,
				"display_name": candidate.token.DisplayName,
			})
			return
		}
		if input.Action == "confirm" {
			if pending == nil || !time.Now().Before(pending.expiry) || !strings.EqualFold(pending.primary, primary) || (app.standalone && strings.EqualFold(pending.accountID(), primary)) {
				http.Error(w, "Account conflict", 409)
				return
			}
			token = &pending.token
		}
		bot.Lock()
		defer bot.Unlock()
		if input.Action == "confirm" || input.Action == "use_primary" {
			app.mu.Lock()
			unchanged := strings.EqualFold(app.nightbotPrimaryID(), primary)
			app.mu.Unlock()
			if !unchanged || (input.Action == "confirm" && !time.Now().Before(pending.expiry)) || (input.Action == "use_primary" && app.standalone) {
				http.Error(w, "Account conflict", 409)
				return
			}
		}
		// Close the old connection before any rotation or disconnect attempt.
		bot.invalidate()
		l, err := acquireBotLease()
		if err != nil {
			http.Error(w, "Nightbot lease unavailable", 503)
			return
		}
		clean := true
		defer func() {
			if l.ctx.Err() == nil {
				l.finish(clean)
			}
		}()
		if input.Action == "disconnect" {
			if _, err := l.request(http.MethodDelete, "", nil); err != nil || !l.finish(true) {
				http.Error(w, "Credential store unavailable", 503)
				return
			}
			bot.failure = ""
			bot.lastVerified = time.Time{}
			bot.credentialType = ""
			bot.credentialAccount = ""
			bot.retry = time.Time{}
			bot.reauthRequired = false
			json.NewEncoder(w).Encode(map[string]string{"status": "unlinked"})
			return
		}
		// Provisioning only exchanges Epic/EOS tokens; it never opens PsyNet.
		// Keep the lease unarmed until the broker actually opens a game session.
		if !l.check("renew") {
			http.Error(w, "Nightbot lease unavailable", 503)
			return
		}
		var device *rlapi.EpicDeviceAuth
		egs := rlapi.NewSessionEGS(l.ctx)
		if input.Action == "use_primary" {
			device = &rlapi.EpicDeviceAuth{AccountID: primary, NightbotUsePrimary: true}
		} else if pending != nil && pending.eos != nil {
			if _, err = verifiedNightbotEOS(pending.eos, pending.eos.AccountID, primary); err == nil {
				if strings.EqualFold(pending.eos.AccountID, primary) {
					device = &rlapi.EpicDeviceAuth{AccountID: primary, NightbotUsePrimary: true}
				} else {
					device = &rlapi.EpicDeviceAuth{AccountID: pending.eos.AccountID, EOSRefreshToken: pending.eos.RefreshToken}
				}
			}
		} else if token.RefreshToken != "" {
			if token.ExpiresAt == "" && token.ExpiresIn > 0 {
				token.ExpiresAt = time.Now().Add(time.Duration(token.ExpiresIn) * time.Second).Format(time.RFC3339)
			}
			_, _, err = exchangeBotAccess(egs, token, token.AccountID, primary)
			if err == nil {
				device = &rlapi.EpicDeviceAuth{AccountID: token.AccountID, RefreshToken: token.RefreshToken}
			}
		} else {
			device, err = provisionVerifiedNightbot(egs, token, primary)
		}
		if err != nil {
			http.Error(w, "Authorization or device verification failed", 422)
			return
		}
		app.mu.Lock()
		same := !nbEpicID.MatchString(app.nightbotPrimaryID()) || (strings.EqualFold(app.nightbotPrimaryID(), device.AccountID) && !device.NightbotUsePrimary) || !strings.EqualFold(app.nightbotPrimaryID(), primary)
		app.mu.Unlock()
		if same {
			http.Error(w, "Account conflict", 409)
			return
		}
		clean = true
		if !l.check("renew") {
			http.Error(w, "Nightbot lease unavailable", 503)
			return
		}
		if err = persistBotCredential(l, device); err != nil {
			http.Error(w, "Credential store unavailable", 503)
			return
		}
		saved, err := l.request("GET", "", nil)
		if err != nil || saved == nil || *saved != *device || !l.finish(true) {
			http.Error(w, "Credential verification failed", 503)
			return
		}
		bot.failure = ""
		bot.lastVerified = time.Time{}
		bot.reauthRequired = false
		bot.retry = time.Time{}
		bot.credentialAccount = device.AccountID
		bot.credentialType = "device"
		if device.NightbotUsePrimary {
			bot.credentialType = "primary"
		}
		if device.RefreshToken != "" {
			bot.credentialType = "refresh"
		}
		if device.EOSRefreshToken != "" {
			bot.credentialType = "eos_refresh"
		}
		json.NewEncoder(w).Encode(map[string]string{"status": "linked"})
	})
	mux.HandleFunc("GET /auth/nightbot/egs", handler)
	mux.HandleFunc("POST /auth/nightbot/egs", handler)
}

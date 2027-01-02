package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/dank/rlapi"
)

// Device authorization is separate from App.device and never touches primary
// tokens. Only the short user code and provider URL reach the owner browser.
type nightbotDeviceFlow struct {
	generation                                        uint64
	cancel                                            context.CancelFunc
	nonce, userCode, verificationURL, status, failure string
	expires                                           time.Time
}

func (p *nightbotAccountPreview) accountID() string {
	if p.eos != nil {
		return p.eos.AccountID
	}
	return p.token.AccountID
}

func verifiedNightbotEOS(t *rlapi.EOSTokenResponse, account, primary string) (nightbotAccountConfig, error) {
	if t == nil || !nbEpicID.MatchString(account) || !nbEpicID.MatchString(primary) ||
		!strings.EqualFold(t.AccountID, account) ||
		t.AccessToken == "" || t.RefreshToken == "" || len(t.RefreshToken) > 4096 {
		return nightbotAccountConfig{}, errors.New("invalid_token_identity")
	}
	end, err := time.Parse(time.RFC3339, t.ExpiresAt)
	if t.ExpiresAt == "" && t.ExpiresIn > 30 && t.ExpiresIn <= 86400 {
		end, err = time.Now().Add(time.Duration(t.ExpiresIn)*time.Second), nil
	}
	cfg := nightbotAccountConfig{AccountID: account, AccessToken: t.AccessToken, ExpiresAt: end}
	if err != nil || !time.Now().Add(30*time.Second).Before(end) || (!strings.EqualFold(account, primary) && validateNightbotSessionCredentials(cfg, primary) != nil) {
		return nightbotAccountConfig{}, errors.New("token_expiry_validation")
	}
	return cfg, nil
}

func validNightbotDevice(d *rlapi.DeviceAuthResponse) bool {
	if d == nil || d.UserCode == "" || len(d.UserCode) > 32 || d.DeviceCode == "" || len(d.DeviceCode) > 4096 ||
		d.ExpiresIn <= 0 || d.ExpiresIn > 1800 || d.Interval <= 0 || d.Interval > 60 {
		return false
	}
	for _, c := range d.UserCode {
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
			return false
		}
	}
	u, err := url.Parse(d.VerificationURI)
	return err == nil && u.Scheme == "https" && u.User == nil && u.Port() == "" && (u.Hostname() == "www.epicgames.com" || u.Hostname() == "epicgames.com") && u.Fragment == ""
}

func (s *nightbotAuthorizationState) deviceSnapshot() map[string]any {
	s.Lock()
	defer s.Unlock()
	d := s.device
	if d == nil {
		return map[string]any{"status": "idle"}
	}
	if !time.Now().Before(d.expires) {
		d.cancel()
		s.device = nil
		s.pending = nil
		s.nonce = ""
		s.generation++
		return map[string]any{"status": "expired"}
	}
	out := map[string]any{"status": d.status, "expires_at": d.expires, "nonce": d.nonce}
	if d.status == "awaiting_authorization" {
		out["user_code"] = d.userCode
		out["verification_url"] = d.verificationURL
	}
	if d.status == "confirmation_required" && s.pending != nil {
		out["account_id"] = s.pending.accountID()
		out["shared_primary"] = strings.EqualFold(s.pending.accountID(), s.pending.primary)
	}
	if d.failure != "" {
		out["error"] = d.failure
	}
	return out
}

func (s *nightbotAuthorizationState) cancelDevice(nonce string) bool {
	s.Lock()
	defer s.Unlock()
	if s.device == nil || nonce == "" || subtle.ConstantTimeCompare([]byte(nonce), []byte(s.device.nonce)) != 1 {
		return false
	}
	s.device.cancel()
	s.device = nil
	s.pending = nil
	s.nonce = ""
	s.generation++
	return true
}

func (a *App) startNightbotDevice(w http.ResponseWriter, r *http.Request, generation uint64) {
	a.mu.Lock()
	primary := a.nightbotPrimaryID()
	a.mu.Unlock()
	if !nbEpicID.MatchString(primary) {
		http.Error(w, "Primary identity unavailable", 503)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	d, err := rlapi.NewSessionEGS(ctx).AuthenticateWithDevice()
	cancel()
	if err != nil || !validNightbotDevice(d) {
		http.Error(w, "Could not create Epic device code", 502)
		return
	}
	nonce, err := newNightbotNonce()
	if err != nil {
		http.Error(w, "Unavailable", 503)
		return
	}
	expiry := time.Now().Add(time.Duration(d.ExpiresIn) * time.Second)
	pollCtx, pollCancel := context.WithDeadline(context.Background(), expiry)
	flow := &nightbotDeviceFlow{generation: generation, cancel: pollCancel, nonce: nonce, userCode: d.UserCode, verificationURL: d.VerificationURI, status: "awaiting_authorization", expires: expiry}
	s := &nightbotAuthorization
	s.Lock()
	if s.generation != generation || a.stopping.Load() {
		s.Unlock()
		pollCancel()
		http.Error(w, "Authorization expired", 403)
		return
	}
	s.device = flow
	s.Unlock()
	go func() {
		defer pollCancel()
		token, err := rlapi.NewSessionEGS(pollCtx).WaitForDeviceAuthorizationContext(pollCtx, d)
		a.mu.Lock()
		current := a.nightbotPrimaryID()
		a.mu.Unlock()
		s.finishDevice(flow, token, err, primary, current)

	}()
	json.NewEncoder(w).Encode(s.deviceSnapshot())
}

func (s *nightbotAuthorizationState) finishDevice(flow *nightbotDeviceFlow, token *rlapi.EOSTokenResponse, err error, primary, current string) {
	s.Lock()
	defer s.Unlock()
	if s.device != flow || s.generation != flow.generation {
		return
	}
	flow.userCode = ""
	flow.verificationURL = ""
	if err != nil {
		flow.status = "failed"
		flow.failure = rlapi.DeviceAuthorizationFailureCode(err)
		return
	}
	if !strings.EqualFold(primary, current) || token == nil {
		flow.status = "failed"
		flow.failure = "account_mismatch"
		return
	}
	cfg, err := verifiedNightbotEOS(token, token.AccountID, primary)
	if err != nil {
		flow.status = "failed"
		flow.failure = "invalid_token_response"
		return
	}
	confirmationExpiry := time.Now().Add(2 * time.Minute)
	if cfg.ExpiresAt.Before(confirmationExpiry) {
		confirmationExpiry = cfg.ExpiresAt
	}
	// No credential is persisted before the owner confirms the account.
	s.pending = &nightbotAccountPreview{eos: token, primary: primary, expiry: confirmationExpiry}
	s.nonce = flow.nonce
	s.expires = confirmationExpiry
	flow.status = "confirmation_required"
	flow.expires = confirmationExpiry
	time.AfterFunc(time.Until(confirmationExpiry), func() {
		s.Lock()
		defer s.Unlock()
		if s.device == flow && s.generation == flow.generation {
			s.device = nil
			s.pending = nil
			s.nonce = ""
			s.generation++
		}
	})
}

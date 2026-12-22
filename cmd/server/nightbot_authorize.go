package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/dank/rlapi"
)

var nightbotAuthorization struct {
	sync.Mutex
	nonce   string
	expires time.Time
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
		return nil, unavailable
	}
	if _, _, err = issueBotCredentials(egs, *device, primary); err != nil {
		return nil, unavailable
	}
	return device, nil
}

func registerNightbotAuthorization(mux *http.ServeMux, app *App) {
	handler := adminOnly(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			nightbotAuthorization.Lock()
			nonce := make([]byte, 32)
			if _, err := rand.Read(nonce); err != nil {
				nightbotAuthorization.Unlock()
				http.Error(w, "Unavailable", 503)
				return
			}
			nightbotAuthorization.nonce = base64.RawURLEncoding.EncodeToString(nonce)
			nightbotAuthorization.expires = time.Now().Add(5 * time.Minute)
			value := nightbotAuthorization.nonce
			nightbotAuthorization.Unlock()
			bot.Lock()
			l := bot.lease
			connected := l != nil
			var err error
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
			bot.Unlock()
			if err != nil {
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
			json.NewEncoder(w).Encode(map[string]string{"status": status, "nonce": value, "authorization_url": rlapi.NewEGS().GetAuthURL()})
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
		nightbotAuthorization.Lock()
		valid := nightbotAuthorization.nonce != "" && time.Now().Before(nightbotAuthorization.expires) && subtle.ConstantTimeCompare([]byte(input.Nonce), []byte(nightbotAuthorization.nonce)) == 1
		nightbotAuthorization.nonce = ""
		nightbotAuthorization.Unlock()
		if !valid || app.stopping.Load() {
			http.Error(w, "Authorization expired", 403)
			return
		}
		if input.Action != "disconnect" && (input.Action != "link" || len(input.Code) < 8 || len(input.Code) > 512 || strings.ContainsAny(input.Code, "\r\n")) {
			http.Error(w, "Invalid request", 400)
			return
		}
		var token *rlapi.TokenResponse
		var primary string
		if input.Action == "link" {
			app.mu.Lock()
			primary = app.nightbotPrimaryID()
			app.mu.Unlock()
			if !nbEpicID.MatchString(primary) {
				http.Error(w, "Primary identity unavailable", 503)
				return
			}
			token, err = rlapi.NewSessionEGS(r.Context()).AuthenticateWithCode(input.Code)
			if err != nil || token == nil || !nbEpicID.MatchString(token.AccountID) || token.AccessToken == "" {
				http.Error(w, "Authorization failed", 422)
				return
			}
			if strings.EqualFold(primary, token.AccountID) {
				http.Error(w, "Primary account cannot be linked to Nightbot", 409)
				return
			}
		}
		bot.Lock()
		defer bot.Unlock()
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
			json.NewEncoder(w).Encode(map[string]string{"status": "unlinked"})
			return
		}
		if !l.check("arm") {
			http.Error(w, "Nightbot lease unavailable", 503)
			return
		}
		clean = false
		device, err := provisionVerifiedNightbot(rlapi.NewSessionEGS(l.ctx), token, primary)
		if err != nil {
			http.Error(w, "Authorization or device verification failed", 422)
			return
		}
		app.mu.Lock()
		same := !nbEpicID.MatchString(app.nightbotPrimaryID()) || strings.EqualFold(app.nightbotPrimaryID(), device.AccountID) || !strings.EqualFold(app.nightbotPrimaryID(), primary)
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
		if _, err = l.request(http.MethodPost, "", device); err != nil {
			http.Error(w, "Credential store unavailable", 503)
			return
		}
		saved, err := l.request("GET", "", nil)
		if err != nil || saved == nil || *saved != *device || !l.finish(true) {
			http.Error(w, "Credential verification failed", 503)
			return
		}
		bot.retry = time.Time{}
		json.NewEncoder(w).Encode(map[string]string{"status": "linked"})
	})
	mux.HandleFunc("GET /auth/nightbot/egs", handler)
	mux.HandleFunc("POST /auth/nightbot/egs", handler)
}

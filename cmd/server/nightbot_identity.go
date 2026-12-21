package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/dank/rlapi"
)

var nbEpicID = regexp.MustCompile(`^[a-fA-F0-9]{32}$`)
var nbSteamID = regexp.MustCompile(`^7656119[0-9]{10}$`)

type nbIdentityRequest struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

func registerNightbotIdentity(mux *http.ServeMux, app *App) {
	if os.Getenv("NIGHTBOT_ENABLED") != "true" {
		return
	}
	key := os.Getenv("NIGHTBOT_IDENTITY_KEY")
	if len(key) < 32 {
		panic("NIGHTBOT_IDENTITY_KEY must have at least 32 characters")
	}
	mux.HandleFunc("POST /internal/nightbot/identity", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		auth := r.Header.Get("Authorization")
		expected := "Bearer " + key
		if len(auth) != len(expected) || subtle.ConstantTimeCompare([]byte(auth), []byte(expected)) != 1 {
			http.Error(w, "unauthorized", 401)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		defer r.Body.Close()
		var req nbIdentityRequest
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil {
			http.Error(w, "invalid request", 400)
			return
		}
		var extra any
		if dec.Decode(&extra) != io.EOF {
			http.Error(w, "invalid request", 400)
			return
		}
		var platform rlapi.Platform
		switch req.Kind {
		case "epic_id":
			if !nbEpicID.MatchString(req.Value) {
				http.Error(w, "invalid ID", 400)
				return
			}
			platform = rlapi.PlatformEpic
		case "steam_id":
			if !nbSteamID.MatchString(req.Value) {
				http.Error(w, "invalid ID", 400)
				return
			}
			platform = rlapi.PlatformSteam
		case "epic_name", "steam_vanity":
			http.Error(w, "verified name lookup unavailable", 503)
			return
		default:
			http.Error(w, "unsupported identity type", 400)
			return
		}
		// Until a dedicated authenticated RPC client exists, never allow optional
		// Nightbot traffic to borrow the live website connection by default.
		// Explicit opt-in is only for isolated development environments.
		if os.Getenv("NIGHTBOT_ALLOW_SHARED_RPC") != "true" {
			w.Header().Set("Retry-After", "60")
			http.Error(w, "isolated Nightbot RPC not configured", http.StatusServiceUnavailable)
			return
		}
		// Identity verification is also low priority: do not contend with an
		// in-flight main-site stats refresh.
		if !app.stats.mu.TryLock() {
			w.Header().Set("Retry-After", "2")
			http.Error(w, "Nightbot busy", http.StatusTooManyRequests)
			return
		}
		mainRefreshActive := app.stats.inFlight != nil
		app.stats.mu.Unlock()
		if mainRefreshActive {
			w.Header().Set("Retry-After", "2")
			http.Error(w, "Nightbot busy", http.StatusTooManyRequests)
			return
		}
		id := rlapi.NewPlayerID(platform, req.Value)
		release, ok := acquireNightbotBudget(w)
		if !ok {
			return
		}
		defer release()
		// Nightbot is low priority: never queue behind the main API's mutex.
		if !app.mu.TryLock() {
			w.Header().Set("Retry-After", "2")
			http.Error(w, "Nightbot busy", http.StatusTooManyRequests)
			return
		}
		// Recheck after acquiring the application lock: a primary refresh
		// may have started between the first admission check and now.
		if !app.stats.mu.TryLock() {
			app.mu.Unlock()
			w.Header().Set("Retry-After", "2")
			http.Error(w, "Nightbot busy", http.StatusTooManyRequests)
			return
		}
		mainRefreshNow := app.stats.inFlight != nil
		app.stats.mu.Unlock()
		if mainRefreshNow {
			app.mu.Unlock()
			w.Header().Set("Retry-After", "2")
			http.Error(w, "Nightbot busy", http.StatusTooManyRequests)
			return
		}
		if err := app.ensureAuthLocked(); err != nil {
			app.mu.Unlock()
			http.Error(w, "identity unavailable", 503)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		defer cancel()
		profiles, err := app.rpc.GetProfiles(ctx, []rlapi.PlayerID{id})
		app.mu.Unlock()
		if err != nil {
			http.Error(w, "identity unavailable", 503)
			return
		}
		for _, p := range profiles {
			if !strings.EqualFold(p.PlayerID, string(id)) || p.PlayerName == "" || len(p.PlayerName) > 100 || strings.ContainsAny(p.PlayerName, "\r\n") {
				continue
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"verified": true, "platform": strings.ToLower(string(platform)), "id": strings.ToLower(req.Value), "name": p.PlayerName})
			return
		}
		http.Error(w, "player not verified", 404)
	})
}

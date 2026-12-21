package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"os"
	"regexp"
	"time"

	"github.com/dank/rlapi"
)

var nbStatsEpicID = regexp.MustCompile(`^[a-fA-F0-9]{32}$`)
var nbStatsSteamID = regexp.MustCompile(`^7656119[0-9]{10}$`)

type nbStatsRequest struct {
	Platform string `json:"platform"`
	ID       string `json:"id"`
}

func registerNightbotStats(mux *http.ServeMux, app *App) {
	if os.Getenv("NIGHTBOT_ENABLED") != "true" {
		return
	}
	key := os.Getenv("NIGHTBOT_STATS_KEY")
	if len(key) < 32 {
		panic("NIGHTBOT_STATS_KEY must have at least 32 characters")
	}
	mux.HandleFunc("POST /internal/nightbot/stats", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		auth := r.Header.Get("Authorization")
		expected := "Bearer " + key
		if len(auth) != len(expected) || subtle.ConstantTimeCompare([]byte(auth), []byte(expected)) != 1 {
			http.Error(w, "unauthorized", 401)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		defer r.Body.Close()
		var req nbStatsRequest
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
		switch req.Platform {
		case "epic":
			platform = rlapi.PlatformEpic
		case "steam":
			platform = rlapi.PlatformSteam
		default:
			http.Error(w, "unsupported platform", 400)
			return
		}
		if (req.Platform == "epic" && !nbStatsEpicID.MatchString(req.ID)) || (req.Platform == "steam" && !nbStatsSteamID.MatchString(req.ID)) {
			http.Error(w, "invalid ID", 400)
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
		// The main website's refresh takes precedence over optional Nightbot traffic.
		// This is a nonblocking check; never wait on the shared stats cache mutex.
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
			http.Error(w, "stats unavailable", 503)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		defer cancel()
		result, err := app.rpc.GetCompetitiveSnapshot(ctx, rlapi.NewPlayerID(platform, req.ID))
		app.mu.Unlock()
		if err != nil || result == nil {
			http.Error(w, "stats unavailable", 503)
			return
		}
		out := map[string]any{}
		for _, s := range result.Skills {
			var prefix string
			switch s.Playlist {
			case 10:
				prefix = "1v1"
			case 11:
				prefix = "2v2"
			case 13:
				prefix = "3v3"
			default:
				continue
			}
			if math.IsNaN(s.MMR) || math.IsInf(s.MMR, 0) || s.MMR < 0 {
				continue
			}
			mmr := int(math.Round(s.MMR))
			if mmr < 0 || mmr > 100000 {
				continue
			}
			out[prefix+"_mmr"] = mmr
			if s.Tier >= 0 && s.Tier < len(shortRankNames) {
				rank := shortRankNames[s.Tier]
				if s.Tier > 0 && s.Tier < 22 && s.Division >= 0 && s.Division < len(divisionNames) {
					rank += " Div " + divisionNames[s.Division]
				}
				out[prefix+"_rank"] = rank
			}
		}
		if len(out) == 0 {
			http.Error(w, "no verified stats", 503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(out)
	})
}

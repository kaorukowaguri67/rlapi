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
	"strings"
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
	if len(strings.TrimSpace(key)) < 32 || key == os.Getenv("NIGHTBOT_IDENTITY_KEY") {
		return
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
		release, ok := borrowBot(w, app)
		if !ok {
			return
		}
		defer release()
		ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		defer cancel()
		stop := context.AfterFunc(bot.lease.ctx, cancel)
		defer stop()
		result, err := bot.session.rpc.GetCompetitiveSnapshot(ctx, rlapi.NewPlayerID(platform, req.ID))

		if err != nil || result == nil || !bot.lease.check("renew") {
			if r.Context().Err() == nil || !bot.session.rpc.IsConnected() {
				bot.invalidate()
			}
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
		bot.lastVerified = time.Now()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(out)
	})
}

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
	if len(strings.TrimSpace(key)) < 32 || key == os.Getenv("NIGHTBOT_STATS_KEY") {
		return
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
		case "epic_name":
			platform = rlapi.PlatformEpic
		case "steam_vanity":
			http.Error(w, "verified name lookup unavailable", 503)
			return
		default:
			http.Error(w, "unsupported identity type", 400)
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
		if req.Kind == "epic_name" {
			account, err := lookupEpic(ctx, http.DefaultTransport, bot.directoryToken, req.Value)
			if err != nil {
				if err == errBotDirectoryAuth {
					bot.invalidate()
				}
				http.Error(w, "directory unavailable", 503)
				return
			}
			req.Value = account
		}
		id := rlapi.NewPlayerID(platform, req.Value)
		profiles, err := bot.session.rpc.GetProfiles(ctx, []rlapi.PlayerID{id})

		if err != nil || !bot.lease.check("renew") {
			bot.invalidate()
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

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

// Known IDs are bounded to the session account and the site's configured
// tracked player. No guessing or claiming that an unverified name is real.
func knownEpicCandidates(sessionAccount, trackedPlayer string) []rlapi.PlayerID {
	ids := make([]rlapi.PlayerID, 0, 2)
	add := func(account string) {
		if !nbEpicID.MatchString(account) {
			return
		}
		id := rlapi.NewPlayerID(rlapi.PlatformEpic, strings.ToLower(account))
		for _, known := range ids {
			if known == id {
				return
			}
		}
		ids = append(ids, id)
	}
	add(sessionAccount)
	platform, account, err := rlapi.ParsePlayerID(trackedPlayer)
	if err == nil && platform == rlapi.PlatformEpic {
		add(account)
	}
	return ids
}

func verifiedKnownEpicName(name string, ids []rlapi.PlayerID, profiles map[string]string) (string, string, bool) {
	var matchedID, matchedName string
	for _, id := range ids {
		playerName := profiles[strings.ToLower(string(id))]
		if playerName == "" || !strings.EqualFold(playerName, name) || len(playerName) > 100 || strings.ContainsAny(playerName, "\r\n") {
			continue
		}
		if matchedID != "" {
			return "", "", false
		}
		_, matchedID, _ = rlapi.ParsePlayerID(string(id))
		matchedName = playerName
	}
	return matchedID, matchedName, matchedID != ""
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
		conn, release, ok := borrowBot(w, app)
		if !ok {
			return
		}
		defer release()
		ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		defer cancel()
		stop := context.AfterFunc(conn.ctx, cancel)
		defer stop()
		if req.Kind == "epic_name" {
			directoryCtx, directoryCancel := context.WithTimeout(ctx, 1500*time.Millisecond)
			account, err := lookupEpic(directoryCtx, http.DefaultTransport, conn.directoryToken, req.Value)
			directoryCancel()
			if err == errBotDirectoryBusy {
				w.Header().Set("Retry-After", "60")
				http.Error(w, "directory busy", 429)
				return
			}
			if err != nil {
				// Directory permissions are independent of PsyNet authentication.
				// Do not disconnect or rotate a working game credential on a 401.
				ids := knownEpicCandidates(conn.accountID, rankPlayerID)
				if len(ids) > 0 && ctx.Err() == nil {
					profiles, lookupErr := conn.rpc.GetProfiles(ctx, ids)
					if lookupErr == nil && conn.valid() {
						names := make(map[string]string)
						for _, p := range profiles {
							names[strings.ToLower(p.PlayerID)] = p.PlayerName
						}
						if id, name, ok := verifiedKnownEpicName(req.Value, ids, names); ok {
							w.Header().Set("Content-Type", "application/json")
							_ = json.NewEncoder(w).Encode(map[string]any{"verified": true, "platform": "epic", "id": id, "name": name})
							return
						}
					}
				}
				if err == errBotDirectoryNotFound {
					http.Error(w, "player not verified", 404)
				} else {
					http.Error(w, "Epic display-name directory unavailable; use Epic Account ID", 503)
				}
				return
			}
			req.Value = account
		}
		id := rlapi.NewPlayerID(platform, req.Value)
		profiles, err := conn.rpc.GetProfiles(ctx, []rlapi.PlayerID{id})

		if err != nil || !conn.valid() {
			conn.invalidate()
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

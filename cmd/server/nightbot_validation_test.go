package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestNightbotRejectsInvalidIdentityBeforeRPC(t *testing.T) {
	t.Setenv("NIGHTBOT_ENABLED", "true")
	key := "identity-very-long-secret-test-123456"
	t.Setenv("NIGHTBOT_IDENTITY_KEY", key)
	mux := http.NewServeMux()
	registerNightbotIdentity(mux, nil)
	cases := []struct {
		name, body string
		want       int
	}{
		{"malformed json", "{", 400},
		{"oversized request", `{"kind":"epic_id","value":"` + strings.Repeat("a", 1100) + `"}`, 400},
		{"null body", "null", 400},
		{"empty body", "", 400},

		{"unknown field", `{"kind":"epic_id","value":"abc","extra":true}`, 400},
		{"multiple objects", `{"kind":"epic_id","value":"abc"}{}`, 400},
		{"bad epic id", `{"kind":"epic_id","value":"not-an-id"}`, 400},
		{"bad steam id", `{"kind":"steam_id","value":"123"}`, 400},
		{"unsupported kind", `{"kind":"x","value":"abc"}`, 400},
		{"unverified epic name", `{"kind":"epic_name","value":"Player"}`, 503},
		{"unverified steam vanity", `{"kind":"steam_vanity","value":"Player"}`, 503},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/internal/nightbot/identity", strings.NewReader(tc.body))
			req.Header.Set("Authorization", "Bearer "+key)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("got %d, want %d: %s", rec.Code, tc.want, rec.Body.String())
			}
		})
	}
}

func TestNightbotRejectsInvalidStatsBeforeRPC(t *testing.T) {
	t.Setenv("NIGHTBOT_ENABLED", "true")
	key := "stats-very-long-secret-test-12345678"
	t.Setenv("NIGHTBOT_STATS_KEY", key)
	mux := http.NewServeMux()
	registerNightbotStats(mux, nil)
	cases := []struct {
		name, body string
		want       int
	}{
		{"malformed json", "{", 400},
		{"oversized request", `{"platform":"epic","id":"` + strings.Repeat("a", 1100) + `"}`, 400},
		{"null body", "null", 400},
		{"empty body", "", 400},

		{"unknown field", `{"platform":"epic","id":"abc","extra":true}`, 400},
		{"multiple objects", `{"platform":"epic","id":"abc"}{}`, 400},
		{"bad epic id", `{"platform":"epic","id":"abc"}`, 400},
		{"bad steam id", `{"platform":"steam","id":"123"}`, 400},
		{"unsupported platform", `{"platform":"other","id":"abc"}`, 400},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/internal/nightbot/stats", strings.NewReader(tc.body))
			req.Header.Set("Authorization", "Bearer "+key)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("got %d, want %d: %s", rec.Code, tc.want, rec.Body.String())
			}
		})
	}
}

func TestNightbotDoesNotWaitForPrimaryAPILock(t *testing.T) {
	t.Setenv("NIGHTBOT_ALLOW_SHARED_RPC", "true") // Exercise legacy shared-RPC contention only in this isolated test.
	t.Setenv("NIGHTBOT_ENABLED", "true")
	identityKey := "identity-very-long-secret-test-123456"
	statsKey := "stats-very-long-secret-test-12345678"
	t.Setenv("NIGHTBOT_IDENTITY_KEY", identityKey)
	t.Setenv("NIGHTBOT_STATS_KEY", statsKey)
	nightbotBudget.Lock()
	nightbotBudget.window = time.Now()
	nightbotBudget.used = 0
	nightbotBudget.Unlock()
	app := &App{}
	mux := http.NewServeMux()
	registerNightbotIdentity(mux, app)
	registerNightbotStats(mux, app)
	app.mu.Lock()
	defer app.mu.Unlock()
	cases := []struct {
		path, key, payload string
	}{
		{"/internal/nightbot/identity", identityKey, `{"kind":"epic_id","value":"0123456789abcdef0123456789abcdef"}`},
		{"/internal/nightbot/stats", statsKey, `{"platform":"epic","id":"0123456789abcdef0123456789abcdef"}`},
	}
	for _, tc := range cases {
		t.Run(tc.path, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.payload))
			req.Header.Set("Authorization", "Bearer "+tc.key)
			rec := httptest.NewRecorder()
			done := make(chan struct{})
			go func() {
				defer close(done)
				mux.ServeHTTP(rec, req)
			}()
			select {
			case <-done:
				if rec.Code != http.StatusTooManyRequests {
					t.Fatalf("got %d, want 429", rec.Code)
				}
				if rec.Header().Get("Retry-After") != "2" {
					t.Fatalf("missing Retry-After")
				}
			case <-time.After(time.Second):
				t.Fatal("Nightbot waited on the primary API mutex")
			}
		})
	}
}

func TestNightbotStatsYieldsToMainStatsRefresh(t *testing.T) {
	t.Setenv("NIGHTBOT_ALLOW_SHARED_RPC", "true") // Exercise legacy shared-RPC contention only in this isolated test.
	t.Setenv("NIGHTBOT_ENABLED", "true")
	key := "stats-very-long-secret-test-12345678"
	t.Setenv("NIGHTBOT_STATS_KEY", key)
	app := &App{}
	app.stats.inFlight = make(chan struct{})
	mux := http.NewServeMux()
	registerNightbotStats(mux, app)
	req := httptest.NewRequest(http.MethodPost, "/internal/nightbot/stats", strings.NewReader(`{"platform":"epic","id":"0123456789abcdef0123456789abcdef"}`))
	req.Header.Set("Authorization", "Bearer "+key)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("got %d, want 429", rec.Code)
	}
	if rec.Header().Get("Retry-After") != "2" {
		t.Fatal("missing Retry-After")
	}
}

func TestNightbotStatsDoesNotWaitForStatsCacheLock(t *testing.T) {
	t.Setenv("NIGHTBOT_ALLOW_SHARED_RPC", "true") // Exercise legacy shared-RPC contention only in this isolated test.
	t.Setenv("NIGHTBOT_ENABLED", "true")
	key := "stats-very-long-secret-test-12345678"
	t.Setenv("NIGHTBOT_STATS_KEY", key)
	app := &App{}
	mux := http.NewServeMux()
	registerNightbotStats(mux, app)
	app.stats.mu.Lock()
	defer app.stats.mu.Unlock()
	req := httptest.NewRequest(http.MethodPost, "/internal/nightbot/stats", strings.NewReader(`{"platform":"epic","id":"0123456789abcdef0123456789abcdef"}`))
	req.Header.Set("Authorization", "Bearer "+key)
	rec := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		mux.ServeHTTP(rec, req)
	}()
	select {
	case <-done:
		if rec.Code != http.StatusTooManyRequests {
			t.Fatalf("got %d, want 429", rec.Code)
		}
		if rec.Header().Get("Retry-After") != "2" {
			t.Fatal("missing Retry-After")
		}
	case <-time.After(time.Second):
		t.Fatal("Nightbot waited for the main stats cache mutex")
	}
}

func TestNightbotIdentityYieldsToMainStatsRefresh(t *testing.T) {
	t.Setenv("NIGHTBOT_ALLOW_SHARED_RPC", "true") // Exercise legacy shared-RPC contention only in this isolated test.
	t.Setenv("NIGHTBOT_ENABLED", "true")
	key := "identity-very-long-secret-test-123456"
	t.Setenv("NIGHTBOT_IDENTITY_KEY", key)
	app := &App{}
	app.stats.inFlight = make(chan struct{})
	mux := http.NewServeMux()
	registerNightbotIdentity(mux, app)
	req := httptest.NewRequest(http.MethodPost, "/internal/nightbot/identity", strings.NewReader(`{"kind":"epic_id","value":"0123456789abcdef0123456789abcdef"}`))
	req.Header.Set("Authorization", "Bearer "+key)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("got %d, want 429", rec.Code)
	}
	if rec.Header().Get("Retry-After") != "2" {
		t.Fatal("missing Retry-After")
	}
}

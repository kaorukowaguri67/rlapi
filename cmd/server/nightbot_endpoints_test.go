package main

import (
	"net/http"
	"net/http/httptest"
 "strings"
	"testing"
)

func TestNightbotDisabledByDefault(t *testing.T) {
	t.Setenv("NIGHTBOT_ENABLED", "false")
	mux := http.NewServeMux()
	registerNightbotIdentity(mux, nil)
	registerNightbotStats(mux, nil)
	for _, path := range []string{"/internal/nightbot/identity", "/internal/nightbot/stats"} {
		req := httptest.NewRequest(http.MethodPost, path, nil)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != http.StatusNotFound {
			t.Fatalf("%s returned %d, want 404", path, res.Code)
		}
	}
}

func TestNightbotRejectsUnauthenticatedRequests(t *testing.T) {
	t.Setenv("NIGHTBOT_ENABLED", "true")
	t.Setenv("NIGHTBOT_IDENTITY_KEY", "identity-very-long-secret-test-123456")
	t.Setenv("NIGHTBOT_STATS_KEY", "stats-very-long-secret-test-12345678")
	mux := http.NewServeMux()
	registerNightbotIdentity(mux, nil)
	registerNightbotStats(mux, nil)
	for _, path := range []string{"/internal/nightbot/identity", "/internal/nightbot/stats"} {
		req := httptest.NewRequest(http.MethodPost, path, nil)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != http.StatusUnauthorized {
			t.Fatalf("%s returned %d, want 401", path, res.Code)
		}
	}
}

func TestNightbotSharedRPCFailsClosedBeforeAppAccess(t *testing.T) {
	t.Setenv("NIGHTBOT_ENABLED", "true")
	t.Setenv("NIGHTBOT_ALLOW_SHARED_RPC", "false")
	t.Setenv("NIGHTBOT_IDENTITY_KEY", "identity-very-long-secret-test-123456")
	t.Setenv("NIGHTBOT_STATS_KEY", "stats-very-long-secret-test-12345678")
	mux := http.NewServeMux()
	// A nil App proves requests are rejected before touching live auth or locks.
	registerNightbotIdentity(mux, nil)
	registerNightbotStats(mux, nil)
	cases := []struct {
		path, body, key string
	}{
		{"/internal/nightbot/identity", `{"kind":"epic_id","value":"0123456789abcdef0123456789abcdef"}`, "identity-very-long-secret-test-123456"},
		{"/internal/nightbot/stats", `{"platform":"epic","id":"0123456789abcdef0123456789abcdef"}`, "stats-very-long-secret-test-12345678"},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer "+tc.key)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != http.StatusServiceUnavailable {
			t.Errorf("%s returned %d, want 503", tc.path, res.Code)
		}
	}
}

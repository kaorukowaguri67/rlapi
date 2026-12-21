package main

import (
	"net/http"
	"net/http/httptest"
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

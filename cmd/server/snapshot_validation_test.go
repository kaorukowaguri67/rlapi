package main

import (
	"github.com/dank/rlapi"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSnapshotCompleteness(t *testing.T) {
	rows := []rlapi.Skill{{Playlist: 10}, {Playlist: 11}, {Playlist: 13}}
	if !completeCompetitiveSkills(rows) {
		t.Fatal("placement rows rejected")
	}
	for _, candidate := range [][]rlapi.Skill{nil, rows[:2], append(rows, rows[0]), append(rows[:2:2], rlapi.Skill{Playlist: 13, MMR: math.NaN()}), append(rows[:2:2], rlapi.Skill{Playlist: 13, MatchesPlayed: -1})} {
		if completeCompetitiveSkills(candidate) {
			t.Fatal("accepted invalid snapshot")
		}
	}
}
func TestOwnerReportBoundary(t *testing.T) {
	t.Setenv("DEBUG_USERNAME", "test")
	t.Setenv("DEBUG_PASSWORD", "test")
	handler := perfMiddleware(ownerDashboardOnly(func(http.ResponseWriter, *http.Request) { t.Fatal("reached owner data") }))
	for _, route := range []string{"/debug/history-integrity", "/debug/collector-health"} {
		req := httptest.NewRequest("GET", route, nil)
		req.AddCookie(&http.Cookie{Name: "__Host-rl_debug", Value: "expired"})
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != 401 || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Content-Security-Policy") == "" {
			t.Errorf("unprotected report %s", route)
		}
	}
}

func TestAdministrationOrigin(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "test")
	handler := adminOnly(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })
	for site, code := range map[string]int{"same-origin": 204, "cross-site": 403, "same-site": 403, "none": 204} {
		req := httptest.NewRequest("GET", "/auth/start", nil)
		req.SetBasicAuth("test", "test")
		req.Header.Set("Sec-Fetch-Site", site)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != code {
			t.Errorf("site %s: got %d", site, w.Code)
		}
	}
}

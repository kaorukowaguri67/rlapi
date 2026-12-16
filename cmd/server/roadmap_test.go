package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestTransitionWindow(t *testing.T) {
	t.Setenv("RL_SEASON", "")
	for input, want := range map[string]string{"2026-12-14T07:59:59-08:00": "Season 24", "2026-12-14T16:00:35Z": "Season unknown", "2026-12-14T17:00:00Z": "Season 25", "2027-03-18T06:59:59Z": "Season 25"} {
		at, err := time.Parse(time.RFC3339, input)
		if err != nil || currentSeason(at) != want {
			t.Error(input)
		}
	}
}
func TestStorageAcknowledgment(t *testing.T) {
	t.Setenv("AUTH_BRIDGE_SECRET", "fixture")
	for _, body := range []string{"", "{}", `{"success":false}`, `{"success":true}`} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, body) }))
		t.Setenv("AUTH_BRIDGE_URL", srv.URL)
		err := saveToken("synthetic")
		srv.Close()
		if (err == nil) != (body == `{"success":true}`) {
			t.Error(body)
		}
	}
}

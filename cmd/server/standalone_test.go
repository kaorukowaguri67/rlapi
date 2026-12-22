package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStandaloneRoutesAndAdapterReplay(t *testing.T) {
	t.Setenv("RLAPI_STANDALONE", "true")
	t.Setenv("AUTH_BRIDGE_URL", "https://bridge.example/internal/auth")
	t.Setenv("AUTH_BRIDGE_SECRET", strings.Repeat("a", 64))
	t.Setenv("NIGHTBOT_ENABLED", "true")
	key := strings.Repeat("b", 64)
	t.Setenv("NIGHTBOT_IDENTITY_KEY", key)
	old := bridgeClient.Transport
	defer func() { bridgeClient.Transport = old }()
	status := 204
	bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/internal/adapter-nonce" {
			t.Fatal("wrong replay store")
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(""))}, nil
	})
	handler := standaloneHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key {
			t.Fatal("missing verified identity")
		}
		w.WriteHeader(200)
	}))
	check := func(r *http.Request, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s returned %d, want %d", r.URL, w.Code, want)
		}
	}
	check(httptest.NewRequest("GET", "https://render.example/debug", nil), 404)
	for _, route := range []string{"/auth/manage", "/auth/start", "/auth/status", "/auth/complete"} {
		for _, method := range []string{"GET", "POST"} {
			check(httptest.NewRequest(method, "https://render.example"+route, nil), 404)
		}
	}
	url := "https://render.example/internal/nightbot/identity"
	r := httptest.NewRequest("POST", url, strings.NewReader("{}"))
	r.Header.Set("Authorization", "Bearer "+key)
	check(r, 401)
	r = httptest.NewRequest("POST", url, strings.NewReader("{}"))
	r.Header.Set("Authorization", "Bearer "+key)
	if err := signStandalone(r); err != nil {
		t.Fatal(err)
	}
	for _, pair := range [][2]int{{204, 200}, {429, 429}, {500, 503}} {
		status = pair[0]
		request := httptest.NewRequest("POST", url, strings.NewReader("{}"))
		request.Header = r.Header.Clone()
		check(request, pair[1])
	}
}

func TestNightbotOwnerRoutesWithDashboard(t *testing.T) {
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://bridge.example")
	t.Setenv("NIGHTBOT_ADMIN_API_KEY", strings.Repeat("a", 64))
	t.Setenv("WEBADMIN_PASSWORD", strings.Repeat("b", 64))
	mux := http.NewServeMux()
	registerNightbotAdmin(mux)
	registerNightbotAuthorization(mux, &App{})
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) })
	for _, path := range []string{"/auth/nightbot", "/auth/nightbot/egs"} {
		for _, method := range []string{"GET", "POST"} {
			out := httptest.NewRecorder()
			mux.ServeHTTP(out, httptest.NewRequest(method, path, nil))
			if out.Code != 401 {
				t.Fatalf("%s %s returned %d", method, path, out.Code)
			}
		}
	}
}

func TestStandalonePrimaryAuthIsDisabled(t *testing.T) {
	id := strings.Repeat("a", 32)
	t.Setenv("PRIMARY_EPIC_ACCOUNT_ID", id)
	app := &App{standalone: true, accountID: strings.Repeat("b", 32)}
	if app.nightbotPrimaryID() != id || app.ensureAuthLocked() == nil || app.rpc != nil {
		t.Fatal("standalone consulted stored primary credentials")
	}
}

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
	check(httptest.NewRequest("POST", "https://render.example/auth/complete", nil), 403)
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

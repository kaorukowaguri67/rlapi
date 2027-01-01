package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type accessRoundTrip func(*http.Request) (*http.Response, error)

func (f accessRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestAccessTransportDestinationAndRedirect(t *testing.T) {
	t.Setenv("AUTH_BRIDGE_URL", "https://bridge.example/internal/auth")
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://bridge.example")
	t.Setenv("CF_ACCESS_CLIENT_ID", "test-id")
	t.Setenv("CF_ACCESS_CLIENT_SECRET", "test-secret")
	calls := 0
	transport := accessTransport{next: accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("CF-Access-Client-Id") != "test-id" || r.Header.Get("CF-Access-Client-Secret") != "test-secret" {
			t.Fatal("missing service token")
		}
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": []string{"https://other.example/"}}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	})}
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Get("https://bridge.example/internal/auth?player_id=example")
	if err != nil || resp.StatusCode != 302 || calls != 1 {
		t.Fatalf("redirect handling: response=%v error=%v calls=%d", resp, err, calls)
	}
	resp.Body.Close()
	for _, destination := range []string{"http://bridge.example/internal/auth", "https://other.example/", "https://bridge.example.evil.test/"} {
		if _, err := client.Get(destination); err == nil {
			t.Fatalf("accepted %s", destination)
		}
	}
	if calls != 1 {
		t.Fatal("rejected destination reached network")
	}
	t.Setenv("CF_ACCESS_CLIENT_SECRET", "")
	req := httptest.NewRequest(http.MethodGet, "https://bridge.example/", nil)
	if _, err := transport.RoundTrip(req); err == nil {
		t.Fatal("accepted incomplete token")
	}
}

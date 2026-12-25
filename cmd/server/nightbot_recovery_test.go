package main

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestNightbotRecoveryPolicy(t *testing.T) {
	cases := map[string]time.Duration{"duplicate_login": 180 * time.Second, "rate_limited": 120 * time.Second, "credential_rejected": 300 * time.Second, "build_rejected": 600 * time.Second, "store_unavailable": 30 * time.Second, "ownership_busy": 5 * time.Second, "unknown": 15 * time.Second}
	for code, delay := range cases {
		p := recoveryPolicy(code)
		if p.delay != delay {
			t.Fatalf("%s: %s", code, p.delay)
		}
	}
	if epicBotFailure(errors.New("authentication failed: 400: invalid_grant")) != "credential_rejected" {
		t.Fatal("revoked refresh not classified")
	}
	if epicBotFailure(errors.New("authentication failed: 401: errors.com.epicgames.account.invalid_device_auth")) != "credential_rejected" {
		t.Fatal("revoked device not classified")
	}
	if epicBotFailure(errors.New("429 Too Many Requests")) != "rate_limited" {
		t.Fatal("rate limit not classified")
	}
	t.Setenv("RLAPI_STANDALONE", "true")
	b := nightbotBroker{}
	b.fail("duplicate_login", nil, true)
	if time.Until(b.retry) < 299*time.Second {
		t.Fatal("uncertain socket quarantine omitted")
	}
	w := httptest.NewRecorder()
	b.reportUnavailable(w)
	if w.Code != 503 || w.Header().Get("Retry-After") != "300" {
		t.Fatalf("wrong retry: %v", w.Result())
	}
}

func TestStandaloneStatusDoesNotAcquireFence(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "owner-password")
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://staging.example")
	t.Setenv("NIGHTBOT_CREDENTIAL_STORE_KEY", strings.Repeat("k", 32))
	old := bridgeClient.Transport
	defer func() { bridgeClient.Transport = old }()
	calls := 0
	bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Method != "GET" || r.Header.Get("Nightbot-Action") != "status" || r.Header.Get("Nightbot-Owner") != "" {
			t.Fatal("status attempted to acquire ownership")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"configured":1,"armed":1,"fence":58,"remaining_seconds":0,"retry_after_seconds":0,"automatic_recovery":1}`))}, nil
	})
	mux := http.NewServeMux()
	registerNightbotAuthorization(mux, &App{standalone: true})
	r := httptest.NewRequest("GET", "https://staging.example/auth/nightbot/egs", nil)
	r.SetBasicAuth("owner", "owner-password")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"status":"linked"`) || calls != 1 {
		t.Fatalf("status %d %s calls=%d", w.Code, w.Body.String(), calls)
	}
}

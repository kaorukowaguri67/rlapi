package main

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dank/rlapi"
)

func sharedTestEnv(t *testing.T) {
	t.Helper()
	t.Setenv("RLAPI_STANDALONE", "false")
	t.Setenv("NIGHTBOT_ENABLED", "true")
	t.Setenv("NIGHTBOT_SHARED_INSTANCE", "true")
	t.Setenv("PRIMARY_EPIC_ACCOUNT_ID", strings.Repeat("1", 32))
	t.Setenv("AUTH_BRIDGE_URL", "https://main.example/internal/auth")
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://bot.example")
	t.Setenv("AUTH_BRIDGE_SECRET", strings.Repeat("a", 64))
	t.Setenv("NIGHTBOT_ADMIN_API_KEY", strings.Repeat("b", 64))
	t.Setenv("NIGHTBOT_CREDENTIAL_STORE_KEY", strings.Repeat("c", 64))
	t.Setenv("NIGHTBOT_IDENTITY_KEY", strings.Repeat("d", 64))
	t.Setenv("NIGHTBOT_STATS_KEY", strings.Repeat("e", 64))
	t.Setenv("NIGHTBOT_ADAPTER_NONCE_KEY", strings.Repeat("f", 64))
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	t.Setenv("WEBADMIN_PASSWORD", "owner-password")
	t.Setenv("CF_ACCESS_CLIENT_ID", "")
	t.Setenv("CF_ACCESS_CLIENT_SECRET", "")
}

func TestSharedNightbotConfigurationAndPrimaryPin(t *testing.T) {
	sharedTestEnv(t)
	if !sharedNightbotMode() || validateSharedNightbotConfig() != nil {
		t.Fatal("valid shared configuration rejected")
	}
	a := &App{}
	if a.nightbotPrimaryID() != strings.Repeat("1", 32) {
		t.Fatal("primary exclusion lost on restart")
	}
	if err := a.installTokenLocked(&rlapi.EOSTokenResponse{AccountID: strings.Repeat("2", 32), RefreshToken: "refresh", AccessToken: "access"}); err == nil || a.accountID != "" {
		t.Fatal("primary accepted other account")
	}
	a.accountID = strings.Repeat("2", 32)
	if a.nightbotPrimaryID() != "" {
		t.Fatal("unverified primary identity accepted")
	}
	t.Setenv("NIGHTBOT_ADAPTER_NONCE_KEY", strings.Repeat("a", 64))
	if validateSharedNightbotConfig() == nil {
		t.Fatal("primary bridge key reused")
	}
	t.Setenv("NIGHTBOT_SHARED_INSTANCE", "false")
	if sharedNightbotMode() {
		t.Fatal("opt-out ignored")
	}
}

func TestSharedNightbotSignedRoutesAndSeparateBridge(t *testing.T) {
	sharedTestEnv(t)
	old := bridgeClient.Transport
	defer func() { bridgeClient.Transport = old }()
	replayCalls := 0
	bridgeClient.Transport = accessTransport{next: accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host == "main.example" {
			if r.Header.Get("Authorization") != "Bearer "+strings.Repeat("a", 64) || r.Header.Get("X-RL-Signature") != "" {
				t.Fatal("primary bridge authentication modified")
			}
		} else if r.URL.Host == "bot.example" {
			if r.URL.Path != "/internal/adapter-nonce" || r.Header.Get("Authorization") != "" || r.Header.Get("X-RL-Signature") == "" {
				t.Fatal("nightbot nonce request not signed or wrong host")
			}
			body, _ := io.ReadAll(r.Body)
			if !strings.Contains(string(body), "nonce") {
				t.Fatal("missing nonce")
			}
			replayCalls++
		} else {
			t.Fatal("unexpected origin")
		}
		return &http.Response{StatusCode: 204, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	mainReq := httptest.NewRequest("POST", "https://main.example/internal/auth", strings.NewReader("{}"))
	mainReq.Header.Set("Authorization", "Bearer "+strings.Repeat("a", 64))
	if _, err := bridgeClient.Transport.RoundTrip(mainReq); err != nil {
		t.Fatal(err)
	}
	handler := sharedNightbotHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/internal/nightbot/") && r.Header.Get("Authorization") != "Bearer "+strings.Repeat("d", 64) {
			t.Fatal("adapter authentication missing")
		}
		w.WriteHeader(200)
	}))
	check := func(r *http.Request, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: %d want %d", r.URL, w.Code, want)
		}
	}
	check(httptest.NewRequest("GET", "https://render.example/auth/status", nil), 200)
	req := httptest.NewRequest("POST", "https://render.example/internal/nightbot/identity", strings.NewReader("{}"))
	req.Header.Set("Authorization", "Bearer "+strings.Repeat("d", 64))
	check(req, 401)
	req = httptest.NewRequest("POST", "https://render.example/internal/nightbot/identity", strings.NewReader("{}"))
	req.Header.Set("Authorization", "Bearer "+strings.Repeat("d", 64))
	if err := signStandalone(req); err != nil {
		t.Fatal(err)
	}
	check(req, 200)
	if replayCalls != 1 {
		t.Fatalf("nonce calls = %d", replayCalls)
	}
}

func TestSharedNightbotReadOnlyStatus(t *testing.T) {
	sharedTestEnv(t)
	mockOwnerDB(t, "owner-password")
	old := bridgeClient.Transport
	defer func() { bridgeClient.Transport = old }()
	calls := 0
	bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Host != "bot.example" || r.Method != "GET" || r.Header.Get("Nightbot-Action") != "status" || r.Header.Get("Nightbot-Owner") != "" {
			t.Fatal("status mutated ownership")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"configured":1,"armed":1,"fence":9,"remaining_seconds":0,"retry_after_seconds":119,"automatic_recovery":1}`))}, nil
	})
	mux := http.NewServeMux()
	registerNightbotAuthorization(mux, &App{})
	req := httptest.NewRequest("GET", "https://render.example/auth/nightbot/egs", nil)
	req.SetBasicAuth("owner", "owner-password")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"status":"recovering"`) || calls != 1 {
		t.Fatalf("status %d calls %d %s", w.Code, calls, w.Body.String())
	}
}

func TestUnifiedWorkerSameOriginSignsOnlyNightbot(t *testing.T) {
	sharedTestEnv(t)
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://main.example")
	if err := validateSharedNightbotConfig(); err != nil {
		t.Fatal(err)
	}
	transport := accessTransport{next: accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/internal/auth", "/internal/auth-lease":
			if r.Header.Get("Authorization") != "Bearer "+strings.Repeat("a", 64) || r.Header.Get("X-RL-Signature") != "" {
				t.Fatal("primary auth was signed as Nightbot")
			}
		case "/internal/nightbot-credentials", "/internal/adapter-nonce", "/nightbot/api/admin/controls":
			if r.Header.Get("Authorization") != "" || r.Header.Get("X-RL-Signature") == "" {
				t.Fatal("Nightbot request not signed")
			}
		default:
			t.Fatal("unexpected route")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	for _, path := range []string{"/internal/auth", "/internal/auth-lease", "/internal/nightbot-credentials", "/internal/adapter-nonce", "/nightbot/api/admin/controls"} {
		req := httptest.NewRequest("GET", "https://main.example"+path, nil)
		req.Header.Set("Authorization", "Bearer "+strings.Repeat("a", 64))
		if _, err := transport.RoundTrip(req); err != nil {
			t.Fatal(err)
		}
	}
}

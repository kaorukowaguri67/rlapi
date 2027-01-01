package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUnifiedAdminAccess(t *testing.T) {
	sharedTestEnv(t)
	t.Setenv("AUTH_BRIDGE_URL", "")
	t.Setenv("AUTH_BRIDGE_SECRET", "")
	t.Setenv("WEBADMIN_PASSWORD", "test-owner-password")
	mux := http.NewServeMux()
	registerAdmin(mux)
	mux.HandleFunc("GET /auth/status", adminOnly(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	mux.HandleFunc("POST /auth/complete", adminOnly(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	mux.HandleFunc("GET /debug/performance", ownerDashboardOnly(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	call := func(method, path, body, origin, intent string, cookie *http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://api.example"+path, strings.NewReader(body))
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		if intent != "" {
			r.Header.Set("X-RL-Admin", intent)
		}
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	login := call("GET", "/admin", "", "", "", nil)
	if login.Code != 200 || !strings.Contains(login.Body.String(), "Owner sign in") || strings.Contains(login.Body.String(), "id=\"auth-start\"") {
		t.Fatal("unauthenticated admin received protected markup")
	}
	if w := call("POST", "/admin/login", `{"password":"test-owner-password"}`, "https://evil.example", "1", nil); w.Code != 403 {
		t.Fatal("cross-origin login accepted")
	}
	if w := call("GET", "/admin/nightbot", "", "", "", nil); w.Code != 401 {
		t.Fatal("unauthenticated controls accepted")
	}
	w := call("POST", "/admin/login", `{"password":"test-owner-password"}`, "https://api.example", "1", nil)
	if w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatalf("login status: %d", w.Code)
	}
	cookie := w.Result().Cookies()[0]
	if cookie.Name != adminCookie || !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode {
		t.Fatal("weak admin cookie")
	}
	defer call("POST", "/admin/logout", "", "https://api.example", "1", cookie)
	if w := call("GET", "/admin", "", "", "", cookie); w.Code != 200 || !strings.Contains(w.Body.String(), "id=\"auth-start\"") || w.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("authorized admin missing or cacheable")
	}
	for _, tc := range []struct {
		method, path, origin, intent string
		status                       int
	}{
		{"GET", "/auth/status", "", "1", 204},
		{"GET", "/auth/status", "", "", 401},
		{"GET", "/auth/status", "https://evil.example", "1", 401},
		{"POST", "/auth/complete", "", "1", 401},
		{"POST", "/auth/complete", "https://evil.example", "1", 401},
		{"POST", "/auth/complete", "https://api.example", "1", 204},
		{"GET", "/debug/performance", "", "1", 204},
	} {
		if w := call(tc.method, tc.path, "", tc.origin, tc.intent, cookie); w.Code != tc.status {
			t.Errorf("%s %s: got %d want %d", tc.method, tc.path, w.Code, tc.status)
		}
	}
	if w := call("GET", "/admin/capabilities", "", "", "1", cookie); w.Code != 200 || !strings.Contains(w.Body.String(), `"nightbot_available":true`) {
		t.Fatal("configured Nightbot capability missing")
	}
	if w := call("GET", "/admin/capabilities", "", "", "", cookie); w.Code != 401 {
		t.Fatal("capabilities must require admin intent")
	}
	if w := call("GET", "/admin/nightbot", "", "", "", cookie); w.Code != 200 || !strings.Contains(w.Body.String(), "'X-RL-Admin':'1'") || !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'self'") {
		t.Fatal("embedded Nightbot controls missing authenticated request header")
	}
	t.Setenv("NIGHTBOT_SHARED_INSTANCE", "false")
	if w := call("GET", "/admin/capabilities", "", "", "1", cookie); w.Code != 200 || !strings.Contains(w.Body.String(), `"nightbot_available":false`) {
		t.Fatal("disabled Nightbot capability incorrect")
	}
	if w := call("GET", "/admin/nightbot", "", "", "", cookie); w.Code != 503 {
		t.Fatal("disabled Nightbot controls exposed")
	}
	if w := call("POST", "/admin/logout", "", "https://api.example", "1", cookie); w.Code != 200 {
		t.Fatal("logout failed")
	}
	if w := call("GET", "/auth/status", "", "", "1", cookie); w.Code != 401 {
		t.Fatal("logged-out cookie accepted")
	}
}

func TestUnifiedAdminDoesNotBroadenDebugCredentials(t *testing.T) {
	t.Setenv("AUTH_BRIDGE_URL", "")
	t.Setenv("AUTH_BRIDGE_SECRET", "")
	t.Setenv("WEBADMIN_PASSWORD", "test-owner-password")
	t.Setenv("DEBUG_USERNAME", "debug")
	t.Setenv("DEBUG_PASSWORD", "debug-password")
	r := httptest.NewRequest("POST", "https://api.example/admin/login", strings.NewReader(`{"password":"debug-password"}`))
	r.Header.Set("Origin", "https://api.example")
	r.Header.Set("X-RL-Admin", "1")
	w := httptest.NewRecorder()
	adminLogin(w, r)
	if w.Code != 401 {
		t.Fatal("debug password admitted to privileged admin session")
	}
}

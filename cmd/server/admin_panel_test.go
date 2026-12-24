package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAdminControlCenterRequiresOwnerPassword(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "admin-test-secret")
	mux := http.NewServeMux()
	registerAdminControlCenter(mux)
	for _, tc := range []struct {
		name, method, user, pass string
		status                   int
	}{
		{"no credentials", "GET", "", "", http.StatusUnauthorized},
		{"wrong password", "GET", "owner", "wrong", http.StatusUnauthorized},
		{"valid credentials", "GET", "owner", "admin-test-secret", http.StatusOK},
		{"post not allowed", "POST", "owner", "admin-test-secret", http.StatusMethodNotAllowed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "https://example.test/admin", nil)
			if tc.user != "" {
				req.SetBasicAuth(tc.user, tc.pass)
			}
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, req)
			if w.Code != tc.status {
				t.Fatalf("status = %d, want %d", w.Code, tc.status)
			}
			if tc.status == http.StatusOK {
				body := w.Body.String()
				for _, needle := range []string{"Control Center", "/auth/status", "/health", "Nightbot", "/debug", "start-auth", "complete-auth", "/auth/start", "/auth/complete", "/auth/nightbot?view=1"} {
					if !strings.Contains(body, needle) {
						t.Errorf("admin page missing %q", needle)
					}
				}
				if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
					t.Error("admin page must not be cached")
				}
				if w.Header().Get("Referrer-Policy") != "no-referrer" {
					t.Error("admin page must not leak referrer")
				}
				if w.Header().Get("X-Frame-Options") != "DENY" {
					t.Error("admin page must not be framed")
				}
				if !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
					t.Error("admin page must forbid framing via CSP")
				}
			}
		})
	}
}

func TestAdminControlCenterRejectsCrossSiteRequest(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "admin-test-secret")
	mux := http.NewServeMux()
	registerAdminControlCenter(mux)
	req := httptest.NewRequest("GET", "https://example.test/admin", nil)
	req.SetBasicAuth("owner", "admin-test-secret")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", w.Code)
	}
}

func TestAdminControlCenterRejectsSameSiteRequest(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "admin-test-secret")
	mux := http.NewServeMux()
	registerAdminControlCenter(mux)
	req := httptest.NewRequest("GET", "https://example.test/admin", nil)
	req.SetBasicAuth("owner", "admin-test-secret")
	req.Header.Set("Sec-Fetch-Site", "same-site")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", w.Code)
	}
}

func TestAdminControlCenterFailsClosedWithoutPassword(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "")
	mux := http.NewServeMux()
	registerAdminControlCenter(mux)
	req := httptest.NewRequest("GET", "https://example.test/admin", nil)
	req.SetBasicAuth("owner", "")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
}

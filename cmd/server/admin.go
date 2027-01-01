package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

//go:embed web/admin/index.html web/admin/login.html web/admin/admin.css web/admin/admin.js
var adminFiles embed.FS

const adminCookie = "__Host-rl_admin"

var adminSessions = struct {
	sync.Mutex
	tokens   map[[32]byte]time.Time
	failures int
	retryAt  time.Time
}{tokens: make(map[[32]byte]time.Time)}

func adminSessionAuthorized(r *http.Request) bool {
	if ownerDBConfigured() {
		_, status := ownerSession(r)
		return status == 200
	}
	if os.Getenv("WEBADMIN_PASSWORD") == "" {
		return false
	}
	cookie, err := r.Cookie(adminCookie)
	if err != nil {
		return false
	}
	key := sha256.Sum256([]byte(cookie.Value))
	adminSessions.Lock()
	defer adminSessions.Unlock()
	expiry, ok := adminSessions.tokens[key]
	return ok && time.Now().Before(expiry)
}

// Cookie-backed sensitive API operations require an explicit custom header.
// Cross-origin browsers cannot supply it without a successful CORS preflight;
// mutating methods also require the exact HTTPS Origin.
func adminAPIAuthorized(r *http.Request) bool {
	if r.Header.Get("X-RL-Admin") != "1" || !adminSessionAuthorized(r) {
		return false
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site == "cross-site" || site == "same-site" {
		return false
	}
	if (r.Method != http.MethodGet || r.Header.Get("Origin") != "") && !debugSameOrigin(r) {
		return false
	}
	switch r.URL.Path {
	case "/admin/capabilities", "/auth/start", "/auth/complete", "/auth/status", "/auth/nightbot", "/auth/nightbot/egs",
		"/debug/performance", "/debug/collector-health", "/debug/history-integrity", "/debug/theme-resets":
		return true
	}
	return false
}

func adminHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
}

func serveAdminFile(w http.ResponseWriter, name, contentType string) {
	adminHeaders(w)
	data, err := adminFiles.ReadFile("web/admin/" + name)
	if err != nil {
		http.Error(w, "Unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", contentType)
	_, _ = w.Write(data)
}

// The capability describes configured routing, not a successful Epic login.
func adminNightbotAvailable() bool {
	return sharedNightbotMode() && validateSharedNightbotConfig() == nil
}

func registerAdmin(mux *http.ServeMux) {
	mux.HandleFunc("GET /admin", func(w http.ResponseWriter, r *http.Request) {
		if !adminSessionAuthorized(r) {
			serveAdminFile(w, "login.html", "text/html; charset=utf-8")
			return
		}
		serveAdminFile(w, "index.html", "text/html; charset=utf-8")
	})
	mux.HandleFunc("GET /admin/{$}", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/admin", http.StatusSeeOther)
	})
	mux.HandleFunc("GET /admin/admin.css", func(w http.ResponseWriter, r *http.Request) {
		serveAdminFile(w, "admin.css", "text/css; charset=utf-8")
	})
	mux.HandleFunc("GET /admin/admin.js", func(w http.ResponseWriter, r *http.Request) {
		serveAdminFile(w, "admin.js", "text/javascript; charset=utf-8")
	})
	mux.HandleFunc("POST /admin/login", adminLogin)
	mux.HandleFunc("POST /admin/logout", adminLogout)
	mux.HandleFunc("POST /admin/change-password", ownerCredentialAction)
	mux.HandleFunc("POST /admin/reset-password", ownerCredentialAction)
	mux.HandleFunc("POST /admin/recovery-code", ownerCredentialAction)
	mux.HandleFunc("GET /admin/capabilities", func(w http.ResponseWriter, r *http.Request) {
		adminHeaders(w)
		if !adminAPIAuthorized(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Admin session required"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"nightbot_available": adminNightbotAvailable()})
	})
	mux.HandleFunc("GET /admin/nightbot", func(w http.ResponseWriter, r *http.Request) {
		adminHeaders(w)
		if !adminSessionAuthorized(r) {
			http.Error(w, "Admin session required", http.StatusUnauthorized)
			return
		}
		if !adminNightbotAvailable() {
			http.Error(w, "Nightbot is not configured on this instance.", http.StatusServiceUnavailable)
			return
		}
		// Reuse the tested owner controls; the legacy standalone view is unchanged.
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		page := strings.Replace(nightbotAdminPage, "headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{}", "headers:{'Content-Type':'application/json','X-RL-Admin':'1'},body:JSON.stringify(payload)}:{headers:{'X-RL-Admin':'1'}}", 1)
		_, _ = io.WriteString(w, page)
	})
}

func adminLogin(w http.ResponseWriter, r *http.Request) {
	adminHeaders(w)
	if !debugSameOrigin(r) || r.Header.Get("X-RL-Admin") != "1" {
		writeJSON(w, 403, map[string]string{"error": "Same-origin HTTPS required"})
		return
	}
	expected := os.Getenv("WEBADMIN_PASSWORD")
	if expected == "" && !ownerDBConfigured() {
		writeJSON(w, 503, map[string]string{"error": "Web admin password is not configured"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var body struct{ Password string }
	if json.NewDecoder(r.Body).Decode(&body) != nil {
		writeJSON(w, 400, map[string]string{"error": "Invalid login"})
		return
	}
	if ownerDBConfigured() {
		databaseAdminLogin(w, r, body.Password)
		return
	}
	adminSessions.Lock()
	defer adminSessions.Unlock()
	now := time.Now()
	if !now.Before(adminSessions.retryAt) {
		adminSessions.failures = 0
		adminSessions.retryAt = now.Add(5 * time.Minute)
	}
	if adminSessions.failures >= 12 {
		w.Header().Set("Retry-After", "300")
		writeJSON(w, 429, map[string]string{"error": "Too many attempts. Try again later."})
		return
	}
	got, want := sha256.Sum256([]byte(body.Password)), sha256.Sum256([]byte(expected))
	if subtle.ConstantTimeCompare(got[:], want[:]) != 1 {
		adminSessions.failures++
		writeJSON(w, 401, map[string]string{"error": "Invalid password"})
		return
	}
	var nonce [32]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		writeJSON(w, 500, map[string]string{"error": "Session creation failed"})
		return
	}
	adminSessions.failures = 0
	for key, expiry := range adminSessions.tokens {
		if !now.Before(expiry) {
			delete(adminSessions.tokens, key)
		}
	}
	if len(adminSessions.tokens) >= 32 {
		for key := range adminSessions.tokens {
			delete(adminSessions.tokens, key)
			break
		}
	}
	token := base64.RawURLEncoding.EncodeToString(nonce[:])
	expiry := now.Add(8 * time.Hour)
	adminSessions.tokens[sha256.Sum256([]byte(token))] = expiry
	http.SetCookie(w, &http.Cookie{Name: adminCookie, Value: token, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, Expires: expiry, MaxAge: 28800})
	writeJSON(w, 200, map[string]bool{"authenticated": true})
}

func adminLogout(w http.ResponseWriter, r *http.Request) {
	adminHeaders(w)
	if !debugSameOrigin(r) || r.Header.Get("X-RL-Admin") != "1" {
		writeJSON(w, 403, map[string]string{"error": "Same-origin HTTPS required"})
		return
	}
	if ownerDBConfigured() {
		if token := ownerCookieHash(r); token != "" {
			if _, status := ownerCall(r.Context(), map[string]any{"op": "logout", "token": token}); status != 200 {
				ownerError(w, status)
				return
			}
		}
	} else if cookie, err := r.Cookie(adminCookie); err == nil {
		adminSessions.Lock()
		delete(adminSessions.tokens, sha256.Sum256([]byte(cookie.Value)))
		adminSessions.Unlock()
	}
	http.SetCookie(w, &http.Cookie{Name: adminCookie, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: -1})
	writeJSON(w, 200, map[string]bool{"authenticated": false})
}

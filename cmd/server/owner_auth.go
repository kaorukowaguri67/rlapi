package main

import (
	"bytes"
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const ownerIterations = 600000

type ownerReply struct {
	PasswordSalt string `json:"password_salt"`
	PasswordHash string `json:"password_hash"`
	RecoveryHash string `json:"recovery_hash"`
	Generation   int64  `json:"generation"`
}

var ownerHTTP = &http.Client{Transport: accessTransport{next: http.DefaultTransport}, Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func ownerDBConfigured() bool {
	return os.Getenv("AUTH_BRIDGE_URL") != "" || os.Getenv("AUTH_BRIDGE_SECRET") != ""
}
func ownerCall(ctx context.Context, body map[string]any) (ownerReply, int) {
	var out ownerReply
	u, e := url.Parse(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"), "/"))
	secret := os.Getenv("AUTH_BRIDGE_SECRET")
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "/internal/auth" || secret == "" {
		return out, 503
	}
	u.Path = "/internal/owner-auth"
	payload, e := json.Marshal(body)
	if e != nil {
		return out, 503
	}
	req, e := http.NewRequestWithContext(ctx, "POST", u.String(), bytes.NewReader(payload))
	if e != nil {
		return out, 503
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	req.Header.Set("Content-Type", "application/json")
	res, e := ownerHTTP.Do(req)
	if e != nil {
		return out, 503
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return out, res.StatusCode
	}
	if json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&out) != nil {
		return out, 503
	}
	return out, 200
}
func ownerHash(password, saltHex string) (string, error) {
	salt, e := hex.DecodeString(saltHex)
	if e != nil || len(salt) != 16 {
		return "", errors.New("invalid verifier")
	}
	hash, e := pbkdf2.Key(sha256.New, password, salt, ownerIterations, 32)
	if e != nil {
		return "", e
	}
	return hex.EncodeToString(hash), nil
}
func ownerVerifier(password string) (string, string, error) {
	var salt [16]byte
	if _, e := rand.Read(salt[:]); e != nil {
		return "", "", e
	}
	s := hex.EncodeToString(salt[:])
	h, e := ownerHash(password, s)
	return s, h, e
}
func ownerToken() (string, error) {
	var b [32]byte
	_, e := rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:]), e
}
func ownerDigest(s string) string { b := sha256.Sum256([]byte(s)); return hex.EncodeToString(b[:]) }
func ownerCookieHash(r *http.Request) string {
	c, e := r.Cookie(adminCookie)
	if e != nil || len(c.Value) != 43 {
		return ""
	}
	return ownerDigest(c.Value)
}
func ownerSession(r *http.Request) (ownerReply, int) {
	token := ownerCookieHash(r)
	if token == "" {
		return ownerReply{}, 401
	}
	return ownerCall(r.Context(), map[string]any{"op": "session", "token": token})
}
func ownerAttempt(ctx context.Context) (ownerReply, int) {
	reply, status := ownerCall(ctx, map[string]any{"op": "attempt"})
	if status != 404 {
		return reply, status
	}
	// One-time migration of the existing password. Never overwrite a D1 owner.
	legacy := os.Getenv("WEBADMIN_PASSWORD")
	if legacy == "" {
		return reply, 503
	}
	salt, hash, e := ownerVerifier(legacy)
	if e != nil {
		return reply, 503
	}
	if _, s := ownerCall(ctx, map[string]any{"op": "init", "salt": salt, "hash": hash}); s != 200 {
		return reply, s
	}
	return ownerCall(ctx, map[string]any{"op": "attempt"})
}
func ownerPasswordMatches(r ownerReply, password string) bool {
	if len(password) == 0 || len(password) > 1024 || r.Generation <= 0 {
		return false
	}
	hash, e := ownerHash(password, r.PasswordSalt)
	return e == nil && subtle.ConstantTimeCompare([]byte(hash), []byte(r.PasswordHash)) == 1
}
func ownerError(w http.ResponseWriter, status int) {
	switch status {
	case 401:
		writeJSON(w, 401, map[string]string{"error": "Invalid credentials"})
	case 429:
		w.Header().Set("Retry-After", "300")
		writeJSON(w, 429, map[string]string{"error": "Too many attempts. Try again in five minutes."})
	case 409:
		writeJSON(w, 409, map[string]string{"error": "Credentials changed. Try again."})
	default:
		writeJSON(w, 503, map[string]string{"error": "Owner credential storage unavailable. No credentials were changed."})
	}
}
func databaseAdminLogin(w http.ResponseWriter, r *http.Request, password string) {
	a, status := ownerAttempt(r.Context())
	if status != 200 {
		ownerError(w, status)
		return
	}
	if !ownerPasswordMatches(a, password) {
		ownerError(w, 401)
		return
	}
	token, e := ownerToken()
	if e != nil {
		ownerError(w, 503)
		return
	}
	_, status = ownerCall(r.Context(), map[string]any{"op": "grant", "token": ownerDigest(token), "generation": a.Generation})
	if status != 200 {
		ownerError(w, status)
		return
	}
	expiry := time.Now().Add(8 * time.Hour)
	http.SetCookie(w, &http.Cookie{Name: adminCookie, Value: token, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, Expires: expiry, MaxAge: 28800})
	writeJSON(w, 200, map[string]bool{"authenticated": true})
}
func ownerCredentialAction(w http.ResponseWriter, r *http.Request) {
	adminHeaders(w)
	if !debugSameOrigin(r) || r.Header.Get("X-RL-Admin") != "1" {
		writeJSON(w, 403, map[string]string{"error": "Same-origin HTTPS required"})
		return
	}
	if !ownerDBConfigured() {
		ownerError(w, 503)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var b struct {
		CurrentPassword string
		NewPassword     string
		RecoveryCode    string
	}
	if json.NewDecoder(r.Body).Decode(&b) != nil {
		writeJSON(w, 400, map[string]string{"error": "Invalid request"})
		return
	}
	if r.URL.Path == "/admin/recovery-code" {
		session, status := ownerSession(r)
		if status != 200 {
			ownerError(w, status)
			return
		}
		a, status := ownerAttempt(r.Context())
		if status != 200 {
			ownerError(w, status)
			return
		}
		if a.Generation != session.Generation || !ownerPasswordMatches(a, b.CurrentPassword) {
			ownerError(w, 401)
			return
		}
		code, e := ownerToken()
		if e != nil {
			ownerError(w, 503)
			return
		}
		if _, s := ownerCall(r.Context(), map[string]any{"op": "recovery", "generation": a.Generation, "token": ownerCookieHash(r), "recovery": ownerDigest(code)}); s != 200 {
			ownerError(w, s)
			return
		}
		writeJSON(w, 200, map[string]string{"recovery_code": code})
		return
	}
	if len(b.NewPassword) < 12 || len(b.NewPassword) > 1024 {
		writeJSON(w, 400, map[string]string{"error": "Choose a password of at least 12 characters."})
		return
	}
	recovering := r.URL.Path == "/admin/reset-password"
	var session ownerReply
	if !recovering {
		var status int
		session, status = ownerSession(r)
		if status != 200 {
			ownerError(w, status)
			return
		}
	}
	a, status := ownerAttempt(r.Context())
	if status != 200 {
		ownerError(w, status)
		return
	}
	valid := false
	proof := ""
	if recovering {
		proof = a.RecoveryHash
		valid = len(b.RecoveryCode) == 43 && len(proof) == 64 && subtle.ConstantTimeCompare([]byte(ownerDigest(b.RecoveryCode)), []byte(proof)) == 1
	} else {
		proof = a.PasswordHash
		valid = session.Generation == a.Generation && ownerPasswordMatches(a, b.CurrentPassword)
	}
	if !valid {
		ownerError(w, 401)
		return
	}
	salt, hash, e := ownerVerifier(b.NewPassword)
	if e != nil {
		ownerError(w, 503)
		return
	}
	code, e := ownerToken()
	if e != nil {
		ownerError(w, 503)
		return
	}
	_, status = ownerCall(r.Context(), map[string]any{"op": "rotate", "generation": a.Generation, "salt": salt, "hash": hash, "recovery": ownerDigest(code), "proof": proof, "recovering": recovering})
	if status != 200 {
		ownerError(w, status)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: adminCookie, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: -1})
	writeJSON(w, 200, map[string]string{"recovery_code": code})
}

package main

import (
	"context"
	"crypto/pbkdf2"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOwnerVerifierAndBridgeFailClosed(t *testing.T) {
	salt, hash, e := ownerVerifier("test password 123")
	if e != nil {
		t.Fatal(e)
	}
	if len(salt) != 32 || len(hash) != 64 {
		t.Fatal("wrong verifier lengths")
	}
	a := ownerReply{PasswordSalt: salt, PasswordHash: hash, Generation: 1}
	if !ownerPasswordMatches(a, "test password 123") || ownerPasswordMatches(a, "wrong password") {
		t.Fatal("password check")
	}
	b, e := pbkdf2.Key(sha256.New, "password", []byte("salt"), 1, 32)
	if e != nil || hex.EncodeToString(b) != "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b" {
		t.Fatal("PBKDF2 test vector")
	}
	t.Setenv("WEBADMIN_PASSWORD", "legacy-old-password")
	t.Setenv("AUTH_BRIDGE_URL", "https://invalid.invalid/internal/auth")
	t.Setenv("AUTH_BRIDGE_SECRET", "test-only")
	old := ownerHTTP
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/owner-auth" || r.Header.Get("Authorization") != "Bearer test-only" {
			t.Error("incorrect bridge request")
		}
		w.WriteHeader(503)
	}))
	defer server.Close()
	ownerHTTP = server.Client()
	defer func() { ownerHTTP = old }()
	t.Setenv("AUTH_BRIDGE_URL", server.URL+"/internal/auth")
	r := httptest.NewRequest("POST", "https://owner.example/admin/login", strings.NewReader(`{"password":"legacy-old-password"}`))
	r.Header.Set("Origin", "https://owner.example")
	r.Header.Set("X-RL-Admin", "1")
	w := httptest.NewRecorder()
	adminLogin(w, r)
	if w.Code != 503 || len(w.Result().Cookies()) != 0 {
		t.Fatal("legacy fallback on unavailable database")
	}
}
func TestOwnerBridgeMigrationAndLogin(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "original owner password")
	t.Setenv("AUTH_BRIDGE_SECRET", "test-only")
	var verifier ownerReply
	var token string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-only" {
			w.WriteHeader(401)
			return
		}
		var body map[string]any
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			w.WriteHeader(400)
			return
		}
		switch body["op"] {
		case "attempt":
			if verifier.Generation == 0 {
				w.WriteHeader(404)
				return
			}
			_ = json.NewEncoder(w).Encode(verifier)
		case "init":
			if verifier.Generation == 0 {
				verifier = ownerReply{PasswordSalt: body["salt"].(string), PasswordHash: body["hash"].(string), Generation: 1}
			}
			_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
		case "grant":
			token = body["token"].(string)
			_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
		case "session":
			if token == "" || body["token"] != token {
				w.WriteHeader(401)
				return
			}
			_ = json.NewEncoder(w).Encode(ownerReply{Generation: 1})
		default:
			w.WriteHeader(400)
		}
	}))
	defer server.Close()
	old := ownerHTTP
	ownerHTTP = server.Client()
	defer func() { ownerHTTP = old }()
	t.Setenv("AUTH_BRIDGE_URL", server.URL+"/internal/auth")
	a, status := ownerAttempt(context.Background())
	if status != 200 || !ownerPasswordMatches(a, "original owner password") {
		t.Fatal("migration failed")
	}
	t.Setenv("WEBADMIN_PASSWORD", "obsolete environment password")
	r := httptest.NewRequest("POST", "https://owner.example/admin/login", nil)
	w := httptest.NewRecorder()
	databaseAdminLogin(w, r, "original owner password")
	if w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatal("D1 login failed")
	}
	r.AddCookie(w.Result().Cookies()[0])
	if !adminSessionAuthorized(r) {
		t.Fatal("D1 session not recognized")
	}
	if token == w.Result().Cookies()[0].Value {
		t.Fatal("plaintext session token stored")
	}
	w = httptest.NewRecorder()
	databaseAdminLogin(w, r, "obsolete environment password")
	if w.Code != 401 {
		t.Fatal("old environment password still accepted")
	}
}

// mockOwnerDB keeps existing admin and shared Nightbot tests on the database
// authentication path without contacting a real worker.
func mockOwnerDB(t *testing.T, password string) {
	t.Helper()
	salt, hash, err := ownerVerifier(password)
	if err != nil {
		t.Fatal(err)
	}
	verifier := ownerReply{PasswordSalt: salt, PasswordHash: hash, Generation: 1}
	sessions := map[string]bool{}
	old := ownerHTTP
	t.Cleanup(func() { ownerHTTP = old })
	ownerHTTP = &http.Client{Transport: accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/internal/owner-auth" || r.Header.Get("Authorization") != "Bearer "+strings.Repeat("a", 64) {
			t.Fatal("unexpected owner database request")
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		status := 200
		var result any = map[string]bool{"ok": true}
		token, _ := body["token"].(string)
		switch body["op"] {
		case "attempt":
			result = verifier
		case "grant":
			sessions[token] = true
		case "session":
			if !sessions[token] {
				status = 401
			} else {
				result = ownerReply{Generation: 1}
			}
		case "logout":
			delete(sessions, token)
		case "verified":
		default:
			t.Fatal("unexpected owner database operation")
		}
		payload, err := json.Marshal(result)
		if err != nil {
			t.Fatal(err)
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(string(payload)))}, nil
	})}
}

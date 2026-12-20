package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func savedCredential(token string) func() (string, error) {
	return func() (string, error) { return token, nil }
}

func TestRejectedRefreshReconcilesRotatedCredential(t *testing.T) {
	a := &App{refreshToken: "old", accessToken: "valid-access", refreshRejections: 1}
	if err := a.rejectedRefreshLocked(savedCredential("new")); err == nil {
		t.Fatal("expected retry")
	}
	if a.refreshToken != "new" || a.manualRequired || a.refreshRejections != 0 || a.accessToken != "valid-access" {
		t.Fatal("did not recover a rotated credential without replacing the usable access token")
	}
	if a.authState != "recovering" {
		t.Fatal("expected automatic recovery")
	}
}

func TestRejectedRefreshRequiresConfirmedStorage(t *testing.T) {
	a := &App{refreshToken: "old"}
	failedRead := func() (string, error) { return "", errors.New("bridge unavailable") }
	for i := 0; i < 4; i++ {
		_ = a.rejectedRefreshLocked(failedRead)
	}
	if a.manualRequired || a.refreshRejections != 0 {
		t.Fatal("unavailable storage is not proof of an invalid saved credential")
	}
	_ = a.rejectedRefreshLocked(savedCredential("old"))
	if a.manualRequired {
		t.Fatal("one rejection should be retried automatically")
	}
	_ = a.rejectedRefreshLocked(savedCredential("old"))
	if !a.manualRequired || !a.authRetry.After(time.Now()) {
		t.Fatal("two confirmed rejections should request owner authorization with periodic recheck")
	}
	changed, err := a.reconcileRefreshLocked(savedCredential("new"))
	if err != nil || !changed || a.manualRequired || a.refreshRejections != 0 {
		t.Fatal("a later saved credential should clear the manual authorization requirement")
	}
}

func TestPendingCredentialCannotBeReplacedByStorage(t *testing.T) {
	a := &App{refreshToken: "new", persistPending: true}
	called := false
	_ = a.rejectedRefreshLocked(func() (string, error) {
		called = true
		return "old", nil
	})
	if called || a.refreshToken != "new" || a.manualRequired || !a.persistPending {
		t.Fatal("pending in-memory credential replaced or rejected")
	}
}

func TestReadSavedRefreshTokenRequiresConfirmation(t *testing.T) {
	for _, tc := range []struct {
		name, response, token string
		wantErr bool
	}{
		{"valid", `{"success":true,"refresh_token":"example"}`, "example", false},
		{"absent", `{"success":true,"auth":null}`, "", false},
		{"negative acknowledgment", `{"success":false,"refresh_token":"example"}`, "", true},
		{"missing acknowledgment", `{"refresh_token":"example"}`, "", true},
		{"malformed", `not json`, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer test-secret" {
					t.Error("unexpected bridge request")
					w.WriteHeader(http.StatusUnauthorized)
					return
				}
				_, _ = w.Write([]byte(tc.response))
			}))
			defer server.Close()
			t.Setenv("AUTH_BRIDGE_URL", server.URL)
			t.Setenv("AUTH_BRIDGE_SECRET", "test-secret")
			got, err := readSavedRefreshToken()
			if (err != nil) != tc.wantErr || got != tc.token {
				t.Fatal("unexpected lookup result")
			}
		})
	}
}

func TestRedactedOAuthErrorsStillTriggerInvalidRefreshRecovery(t *testing.T) {
 for _,code:=range []string{"invalid_grant","invalid_refresh_token","refresh_token_not_found","refresh_token_expired"} {
  t.Run(code,func(t *testing.T){
   err:=errors.New("EOS authentication failed: 400 Bad Request: "+code)
   if !invalidRefresh(err) {t.Fatalf("lost refresh rejection classification for %s",code)}
   a:=&App{refreshToken:"expired",accessToken:"still-valid"}
   _=a.rejectedRefreshLocked(savedCredential("rotated"))
   if a.refreshToken!="rotated"||a.manualRequired {t.Fatal("recovery failed to adopt authoritative token")}
  })
 }
 if invalidRefresh(errors.New("EOS authentication failed: 502 Bad Gateway: provider_error")) {
  t.Fatal("transient provider errors must not be treated as invalid credentials")
 }
}

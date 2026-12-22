package main

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dank/rlapi"
)

type fakeProvisioner struct {
	fakeBotIssuer
	failCode, failDevice bool
}

func (f *fakeProvisioner) AuthenticateWithCode(string) (*rlapi.TokenResponse, error) {
	if f.failCode {
		return nil, unavailable
	}
	return &rlapi.TokenResponse{AccountID: f.id, AccessToken: "egs"}, nil
}
func (f *fakeProvisioner) CreateDeviceAuth(_ string, id string) (*rlapi.EpicDeviceAuth, error) {
	if f.failDevice {
		return nil, unavailable
	}
	return &rlapi.EpicDeviceAuth{AccountID: id, DeviceID: "device", DeviceSecret: "secret"}, nil
}

func TestNightbotProvisioningRejectsConflictAndFailures(t *testing.T) {
	primary := strings.Repeat("1", 32)
	dedicated := strings.Repeat("2", 32)
	f := &fakeProvisioner{fakeBotIssuer: fakeBotIssuer{id: dedicated, end: time.Now().Add(time.Hour).Format(time.RFC3339)}}
	if d, err := provisionNightbot(f, "code", primary); err != nil || d.AccountID != dedicated {
		t.Fatal("provision failed")
	}
	if _, err := provisionNightbot(f, "code", dedicated); err == nil {
		t.Fatal("account conflict accepted")
	}
	f.failCode = true
	if _, err := provisionNightbot(f, "code", primary); err == nil {
		t.Fatal("invalid code accepted")
	}
	f.failCode = false
	f.failDevice = true
	if _, err := provisionNightbot(f, "code", primary); err == nil {
		t.Fatal("failed device accepted")
	}
	f.failDevice = false
	f.end = time.Now().Format(time.RFC3339)
	if _, err := provisionNightbot(f, "code", primary); err == nil {
		t.Fatal("expired token accepted")
	}
}

func TestNightbotCredentialStoreEncryptedRecovery(t *testing.T) {
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://staging.example")
	t.Setenv("NIGHTBOT_CREDENTIAL_STORE_KEY", strings.Repeat("k", 32))
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	t.Setenv("CF_ACCESS_CLIENT_ID", "")
	t.Setenv("CF_ACCESS_CLIENT_SECRET", "")
	previous := bridgeClient.Transport
	defer func() { bridgeClient.Transport = previous }()
	var stored string
	bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer "+strings.Repeat("k", 32) {
			t.Fatal("missing authentication")
		}
		result := &http.Response{StatusCode: 204, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header)}
		switch r.Method {
		case "POST":
			raw, _ := io.ReadAll(r.Body)
			stored = string(raw)
		case "GET":
			result.StatusCode = 200
			result.Body = io.NopCloser(strings.NewReader(`{"ciphertext":"` + stored + `"}`))
		case "DELETE":
			stored = ""
		}
		return result, nil
	})
	device := &rlapi.EpicDeviceAuth{AccountID: strings.Repeat("a", 32), DeviceID: "device", DeviceSecret: "permanent-secret"}
	if _, err := nightbotStore("POST", device); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored, device.DeviceSecret) || strings.Contains(stored, device.AccountID) {
		t.Fatal("plaintext persisted")
	}
	got, err := nightbotStore("GET", nil)
	if err != nil || *got != *device {
		t.Fatal("recovery failed")
	}
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{8}, 32)))
	if _, err = nightbotStore("GET", nil); err == nil {
		t.Fatal("wrong key accepted")
	}
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	if _, err = nightbotStore("DELETE", nil); err != nil {
		t.Fatal(err)
	}
	if got, err = nightbotStore("GET", nil); err != nil || got != nil {
		t.Fatal("disconnect failed")
	}
}

func TestNightbotAuthorizationRequiresOwnerAndNonce(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "owner-password")
	mux := http.NewServeMux()
	registerNightbotAuthorization(mux, &App{})
	request := httptest.NewRequest("POST", "https://site.example/auth/nightbot/egs", strings.NewReader(`{"nonce":"wrong","action":"disconnect"}`))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Origin", "https://site.example")
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)
	if response.Code != 401 {
		t.Fatalf("unauthorized returned %d", response.Code)
	}
	nightbotAuthorization.Lock()
	nightbotAuthorization.nonce = "single-use"
	nightbotAuthorization.expires = time.Now().Add(time.Minute)
	nightbotAuthorization.Unlock()
	for _, origin := range []string{"https://evil.example", "https://site.example"} {
		req := httptest.NewRequest("POST", "https://site.example/auth/nightbot/egs", strings.NewReader(`{"nonce":"wrong","action":"disconnect"}`))
		req.SetBasicAuth("owner", "owner-password")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, req)
		if out.Code != 403 {
			t.Fatalf("bad request returned %d", out.Code)
		}
	}
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://staging.example")
	t.Setenv("NIGHTBOT_CREDENTIAL_STORE_KEY", strings.Repeat("k", 32))
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	previous := bridgeClient.Transport
	defer func() { bridgeClient.Transport = previous }()
	calls := 0
	bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 204, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(""))}, nil
	})
	nightbotAuthorization.Lock()
	nightbotAuthorization.nonce = "once"
	nightbotAuthorization.expires = time.Now().Add(time.Minute)
	nightbotAuthorization.Unlock()
	for attempt := 0; attempt < 2; attempt++ {
		req := httptest.NewRequest("POST", "https://site.example/auth/nightbot/egs", strings.NewReader(`{"nonce":"once","action":"disconnect"}`))
		req.SetBasicAuth("owner", "owner-password")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "https://site.example")
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, req)
		if attempt == 0 && out.Code != 200 || attempt == 1 && out.Code != 403 {
			t.Fatalf("attempt %d returned %d", attempt, out.Code)
		}
	}
	if calls != 1 {
		t.Fatalf("disconnect called %d times", calls)
	}

}

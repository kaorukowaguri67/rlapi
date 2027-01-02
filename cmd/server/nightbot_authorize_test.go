package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"math"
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
	l := &botLease{ctx: context.Background(), owner: strings.Repeat("a", 64), fence: "1"}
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
	if _, err := l.request("POST", "", device); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored, device.DeviceSecret) || strings.Contains(stored, device.AccountID) {
		t.Fatal("plaintext persisted")
	}
	got, err := l.request("GET", "", nil)
	if err != nil || *got != *device {
		t.Fatal("recovery failed")
	}
	original := stored
	stored = "AAAA" + stored[4:]
	if _, err = l.request("GET", "", nil); err == nil {
		t.Fatal("tampered record accepted")
	}
	if _, err = l.request("POST", "", device); err != nil || stored == original {
		t.Fatal("nonce not refreshed")
	}
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{8}, 32)))
	if _, err = l.request("GET", "", nil); err == nil {
		t.Fatal("wrong key accepted")
	}
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	shared := &rlapi.EpicDeviceAuth{AccountID: device.AccountID, NightbotUsePrimary: true}
	if _, err = l.request("POST", "", shared); err != nil {
		t.Fatal("main account selection not persisted")
	}
	if got, err = l.request("GET", "", nil); err != nil || got == nil || *got != *shared {
		t.Fatal("main account selection did not survive storage")
	}
	if _, err = l.request("DELETE", "", nil); err != nil {
		t.Fatal(err)
	}
	if got, err = l.request("GET", "", nil); err != nil || got != nil {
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
		if r.Header.Get("Nightbot-Action") == "acquire" {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"fence":1}`))}, nil
		}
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
	if calls != 3 {
		t.Fatalf("disconnect called %d times", calls)
	}

}

func TestNightbotAccountPreviewDoesNotMutateAndIsSingleUse(t *testing.T) {
	primary := strings.Repeat("1", 32)
	dedicated := strings.Repeat("2", 32)
	now := time.Now()
	token := &rlapi.TokenResponse{
		AccountID: dedicated, AccessToken: "access", RefreshToken: "refresh",
		DisplayName: "Dedicated player", ExpiresIn: 3600,
	}
	candidate, expiry, code := verifiedNightbotPreview(token, primary, now)
	if code != 200 || candidate.token.AccountID != dedicated || candidate.token.DisplayName != token.DisplayName ||
		candidate.token.RefreshToken != token.RefreshToken || !expiry.Equal(now.Add(2*time.Minute)) {
		t.Fatal("preview failed or retained unnecessary credentials")
	}
	for _, tc := range []struct {
		primary string
		token   *rlapi.TokenResponse
		code    int
	}{
		{dedicated, token, 409},
		{"invalid", token, 503},
		{primary, nil, 422},
		{primary, &rlapi.TokenResponse{AccountID: dedicated, AccessToken: "access"}, 422},
		{primary, &rlapi.TokenResponse{AccountID: dedicated, AccessToken: "access", ExpiresAt: now.Add(-time.Minute).Format(time.RFC3339)}, 422},
	} {
		if got, _, status := verifiedNightbotPreview(tc.token, tc.primary, now); got != nil || status != tc.code {
			t.Fatalf("unexpected preview result: %d, want %d", status, tc.code)
		}
	}
	var state nightbotAuthorizationState
	state.reset("initial")
	if _, _, ok := state.consume("initial", "confirm"); ok {
		t.Fatal("confirmed without preview")
	}
	generation, _, ok := state.consume("initial", "preview")
	if !ok || !state.preview(generation, "confirm", candidate, expiry) {
		t.Fatal("could not stage preview")
	}
	if _, _, ok = state.consume("wrong", "confirm"); ok {
		t.Fatal("wrong nonce accepted")
	}
	if _, _, ok = state.consume("confirm", "disconnect"); ok {
		t.Fatal("preview nonce usable for disconnect")
	}
	if _, pending, ok := state.consume("confirm", "cancel"); !ok || pending != candidate {
		t.Fatal("cancel failed")
	}
	if _, _, ok = state.consume("confirm", "confirm"); ok {
		t.Fatal("cancelled preview could be confirmed")
	}
	state.reset("next")
	generation, _, ok = state.consume("next", "preview")
	if !ok || !state.preview(generation, "second", candidate, expiry) {
		t.Fatal("could not stage second preview")
	}
	if _, pending, ok := state.consume("second", "confirm"); !ok || pending != candidate {
		t.Fatal("confirmation failed")
	}
	if _, _, ok = state.consume("second", "confirm"); ok {
		t.Fatal("confirmation replay accepted")
	}
	state.reset("old")
	generation, _, _ = state.consume("old", "preview")
	state.reset("new")
	if state.preview(generation, "stale", candidate, expiry) {
		t.Fatal("stale exchange overwrote newer attempt")
	}
	generation, _, _ = state.consume("new", "preview")
	if state.preview(generation, "expired", candidate, now.Add(-time.Second)) {
		t.Fatal("expired preview installed")
	}
}

func TestNightbotRefreshCredentialValidation(t *testing.T) {
	id := strings.Repeat("a", 32)
	if !validStoredNightbotCredential(rlapi.EpicDeviceAuth{AccountID: id, RefreshToken: "synthetic"}) {
		t.Fatal("refresh rejected")
	}
	if validStoredNightbotCredential(rlapi.EpicDeviceAuth{AccountID: id, RefreshToken: "synthetic", DeviceID: "mixed"}) {
		t.Fatal("mixed credentials accepted")
	}
	if validStoredNightbotCredential(rlapi.EpicDeviceAuth{AccountID: id}) {
		t.Fatal("empty credentials accepted")
	}
}

func TestVerifiedDiagnosticPlaylists(t *testing.T) {
	for _, tc := range []struct {
		name   string
		skills []rlapi.Skill
		want   int
		valid  bool
	}{
		{"complete", []rlapi.Skill{{Playlist: 10, MMR: 600}, {Playlist: 11, MMR: 1000}, {Playlist: 13, MMR: 900}}, 3, true},
		{"partial", []rlapi.Skill{{Playlist: 11, MMR: 1000}, {Playlist: 99, MMR: 500}}, 1, true},
		{"empty", nil, 0, false},
		{"noncompetitive", []rlapi.Skill{{Playlist: 99, MMR: 500}}, 0, false},
		{"duplicate", []rlapi.Skill{{Playlist: 11, MMR: 1000}, {Playlist: 11, MMR: 1010}}, 0, false},
		{"invalid", []rlapi.Skill{{Playlist: 11, MMR: 1000}, {Playlist: 13, MMR: math.NaN()}}, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := verifiedDiagnosticPlaylists(tc.skills)
			if got != tc.want || ok != tc.valid {
				t.Fatalf("got %d/%v, want %d/%v", got, ok, tc.want, tc.valid)
			}
		})
	}
}

func TestNightbotExpiredArmedStatusIsReadOnly(t *testing.T) {
	t.Setenv("WEBADMIN_PASSWORD", "owner-password")
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://staging.example")
	t.Setenv("NIGHTBOT_CREDENTIAL_STORE_KEY", strings.Repeat("k", 32))
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	previous := bridgeClient.Transport
	defer func() { bridgeClient.Transport = previous }()
	calls := 0
	bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 && r.Header.Get("Nightbot-Action") == "acquire" {
			return &http.Response{StatusCode: 409, Body: io.NopCloser(strings.NewReader("Lease unavailable"))}, nil
		}
		if calls == 2 && r.Method == "GET" && r.Header.Get("Nightbot-Action") == "status" && r.Header.Get("Nightbot-Owner") == "" {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"configured":1,"armed":1,"fence":54,"remaining_seconds":0}`))}, nil
		}
		t.Fatalf("unexpected request %s %s", r.Method, r.Header.Get("Nightbot-Action"))
		return nil, nil
	})
	mux := http.NewServeMux()
	registerNightbotAuthorization(mux, &App{})
	req := httptest.NewRequest("GET", "https://site.example/auth/nightbot/egs", nil)
	out := httptest.NewRecorder()
	mux.ServeHTTP(out, req)
	if out.Code != 401 || calls != 0 {
		t.Fatal("unauthorized status reached store")
	}
	req.SetBasicAuth("owner", "owner-password")
	out = httptest.NewRecorder()
	mux.ServeHTTP(out, req)
	if out.Code != 200 || !strings.Contains(out.Body.String(), `"status":"recovery_required"`) || !strings.Contains(out.Body.String(), `"fence":54`) || calls != 2 {
		t.Fatalf("wrong diagnostic: %d %s", out.Code, out.Body.String())
	}
}

func TestNightbotRotatedCredentialReconcilesLostWriteResponse(t *testing.T) {
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://staging.example")
	t.Setenv("NIGHTBOT_CREDENTIAL_STORE_KEY", strings.Repeat("k", 32))
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	old := bridgeClient.Transport
	defer func() { bridgeClient.Transport = old }()
	var stored string
	writes := 0
	bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		switch r.Method {
		case "PATCH":
			return &http.Response{StatusCode: 204, Body: io.NopCloser(strings.NewReader(""))}, nil
		case "POST":
			writes++
			data, _ := io.ReadAll(r.Body)
			stored = string(data)
			return &http.Response{StatusCode: 503, Body: io.NopCloser(strings.NewReader("lost acknowledgement"))}, nil
		case "GET":
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ciphertext":"` + stored + `"}`))}, nil
		}
		t.Fatal("unexpected HTTP method")
		return nil, nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	l := &botLease{owner: strings.Repeat("a", 64), fence: "1", ctx: ctx, cancel: cancel, deadline: time.Now().Add(time.Minute)}
	d := &rlapi.EpicDeviceAuth{AccountID: strings.Repeat("b", 32), RefreshToken: "rotated", NightbotDeviceAttempted: true}
	if err := persistBotCredential(l, d); err != nil || writes != 1 {
		t.Fatalf("lost acknowledgement not recovered: %v writes=%d", err, writes)
	}
}

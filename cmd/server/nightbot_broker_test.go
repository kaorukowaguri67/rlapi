package main

import (
	"context"
	"github.com/dank/rlapi"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type fakeBotIssuer struct {
	id, end string
	calls   int
}

func (f *fakeBotIssuer) AuthenticateWithDeviceAuth(d *rlapi.EpicDeviceAuth) (*rlapi.TokenResponse, error) {
	f.calls++
	return &rlapi.TokenResponse{AccountID: d.AccountID, AccessToken: "directory", ExpiresAt: f.end}, nil
}
func (f *fakeBotIssuer) GetExchangeCode(string) (string, error) { return "code", nil }
func (f *fakeBotIssuer) ExchangeEOSToken(string) (*rlapi.EOSTokenResponse, error) {
	return &rlapi.EOSTokenResponse{AccountID: f.id, AccessToken: "isolated", ExpiresAt: f.end}, nil
}
func TestNightbotBroker(t *testing.T) {
	primary := strings.Repeat("1", 32)
	d := rlapi.EpicDeviceAuth{AccountID: strings.Repeat("2", 32), DeviceID: "device", DeviceSecret: "secret"}
	f := &fakeBotIssuer{id: primary, end: time.Now().Add(time.Hour).Format(time.RFC3339)}
	if _, _, err := issueBotCredentials(f, d, d.AccountID); err == nil || f.calls != 0 {
		t.Fatal("shared login")
	}
	if _, _, err := issueBotCredentials(f, d, primary); err == nil {
		t.Fatal("EOS mismatch")
	}
	f.id = d.AccountID
	for i := 0; i < 2; i++ {
		cfg, token, err := issueBotCredentials(f, d, primary)
		if err != nil || cfg.AccessToken != "isolated" || token != "directory" {
			t.Fatal("renewal failed")
		}
	}
	f.end = time.Now().Format(time.RFC3339)
	if _, _, err := issueBotCredentials(f, d, primary); err == nil {
		t.Fatal("expired")
	}
}

type fakeBotTransport func(*http.Request) (*http.Response, error)

func (f fakeBotTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestNightbotDirectory(t *testing.T) {
	id := strings.Repeat("a", 32)
	for _, status := range []int{200, 302, 401, 429, 503} {
		tr := fakeBotTransport(func(r *http.Request) (*http.Response, error) {
			if r.URL.Host != "account-public-service-prod.ol.epicgames.com" || r.Header.Get("Authorization") != "Bearer dedicated" {
				t.Fatal("wrong destination or token")
			}
			return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(`{"displayName":"An Example","id":"` + id + `"}`))}, nil
		})
		for _, name := range []string{"an example", "another"} {
			got, err := lookupEpic(context.Background(), tr, "dedicated", name)
			if status == 200 && name == "an example" {
				if err != nil || got != id {
					t.Fatal("missing ID")
				}
			} else if err == nil {
				t.Fatal("unverified")
			}
		}
	}
}

type fakeDurableIssuer struct {
	fakeBotIssuer
	fail     bool
	mismatch bool
}

func (f *fakeDurableIssuer) CreateDeviceAuth(_ string, account string) (*rlapi.EpicDeviceAuth, error) {
	if f.fail {
		return nil, unavailable
	}
	if f.mismatch {
		account = strings.Repeat("3", 32)
	}
	return &rlapi.EpicDeviceAuth{AccountID: account, DeviceID: "device", DeviceSecret: "secret"}, nil
}
func TestNightbotDurableCredentialUpgrade(t *testing.T) {
	primary := strings.Repeat("1", 32)
	dedicated := strings.Repeat("2", 32)
	f := &fakeDurableIssuer{fakeBotIssuer: fakeBotIssuer{id: dedicated, end: time.Now().Add(time.Hour).Format(time.RFC3339)}}
	token := &rlapi.TokenResponse{AccountID: dedicated, AccessToken: "access", RefreshToken: "refresh"}
	d, cfg, dir, err := tryDurableNightbot(f, token, primary)
	if err != nil || d == nil || d.AccountID != dedicated || cfg.AccountID != dedicated || dir == "" {
		t.Fatal("valid persistent device rejected")
	}
	f.fail = true
	if d, _, _, err = tryDurableNightbot(f, token, primary); err == nil || d != nil {
		t.Fatal("failed creation accepted")
	}
	f.fail = false
	f.mismatch = true
	if d, _, _, err = tryDurableNightbot(f, token, primary); err == nil || d != nil {
		t.Fatal("mismatched device accepted")
	}
	if d, _, _, err = tryDurableNightbot(f, token, dedicated); err == nil || d != nil {
		t.Fatal("primary identity accepted")
	}
}

func TestNightbotSharedAccountNeverOwnsPrimaryConnection(t *testing.T) {
	primary := strings.Repeat("1", 32)
	b := nightbotBroker{credentialType: "primary", credentialAccount: primary}
	if !b.ready(primary) || b.lease != nil || b.session.rpc != nil {
		t.Fatal("shared mode opened its own connection")
	}
	conn := botConnection{}
	conn.invalidate()
	if !b.invalidate() || b.credentialType != "primary" {
		t.Fatal("shared account selection lost on drain")
	}
}

func TestKnownEpicNameRequiresFreshExactUnambiguousProfile(t *testing.T) {
	session, tracked := strings.Repeat("1", 32), strings.Repeat("2", 32)
	ids := knownEpicCandidates(session, "Epic|"+tracked+"|0")
	if len(ids) != 2 || len(knownEpicCandidates(session, "Epic|"+session+"|0")) != 1 {
		t.Fatal("candidate set was not bounded and deduplicated")
	}
	profiles := map[string]string{strings.ToLower(string(ids[0])): "Session", strings.ToLower(string(ids[1])): "Tracked"}
	if id, name, ok := verifiedKnownEpicName("tracked", ids, profiles); !ok || id != tracked || name != "Tracked" {
		t.Fatal("exact live profile was not verified")
	}
	if _, _, ok := verifiedKnownEpicName("unknown", ids, profiles); ok {
		t.Fatal("unknown name was accepted")
	}
	profiles[strings.ToLower(string(ids[0]))] = "Tracked"
	if _, _, ok := verifiedKnownEpicName("tracked", ids, profiles); ok {
		t.Fatal("ambiguous name was accepted")
	}
}

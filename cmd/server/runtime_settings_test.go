package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
)

func TestManagedRuntimeHydration(t *testing.T) {
	sharedTestEnv(t)
	root := strings.Repeat("0123456789abcdef", 4)
	t.Setenv("AUTH_BRIDGE_SECRET", root)
	t.Setenv("NIGHTBOT_ENABLED", "false")
	old := bridgeClient.Transport
	t.Cleanup(func() { bridgeClient.Transport = old })
	bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/internal/runtime-config" || r.Header.Get("Authorization") != "Bearer "+root {
			t.Fatal("wrong configuration bridge request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"mode":"managed-v1","nightbot_enabled":true,"primary_account_id":"11111111111111111111111111111111"}`))}, nil
	})
	ok, err := hydrateManagedNightbot(context.Background())
	if err != nil || !ok || !sharedNightbotMode() {
		t.Fatal("managed hydration failed")
	}
	if os.Getenv("NIGHTBOT_ADMIN_ORIGIN") != "https://main.example" || os.Getenv("PRIMARY_EPIC_ACCOUNT_ID") != strings.Repeat("1", 32) {
		t.Fatal("primary pin or origin not derived")
	}
	mac := hmac.New(sha256.New, []byte(root))
	mac.Write([]byte("rlapi/managed-nightbot/v1/NIGHTBOT_ADAPTER_NONCE_KEY"))
	if os.Getenv("NIGHTBOT_ADAPTER_NONCE_KEY") != hex.EncodeToString(mac.Sum(nil)) {
		t.Fatal("key derivation mismatch")
	}
	if os.Getenv("NIGHTBOT_ADMIN_API_KEY") == os.Getenv("NIGHTBOT_STATS_KEY") || os.Getenv("NIGHTBOT_ADMIN_API_KEY") == root {
		t.Fatal("keys not isolated")
	}
	key, err := base64.StdEncoding.DecodeString(os.Getenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY"))
	if err != nil || len(key) != 32 {
		t.Fatal("invalid encryption key")
	}
}

package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

type runtimeSettings struct {
	Mode             string `json:"mode"`
	NightbotEnabled  bool   `json:"nightbot_enabled"`
	PrimaryAccountID string `json:"primary_account_id"`
}

func strongRuntimeRoot(root string) bool {
	distinct := map[rune]bool{}
	for _, ch := range root {
		distinct[ch] = true
	}
	return len(root) >= 32 && len(root) <= 256 && len(distinct) >= 12
}

func managedKey(root, name string) []byte {
	mac := hmac.New(sha256.New, []byte(root))
	mac.Write([]byte("rlapi/managed-nightbot/v1/" + name))
	return mac.Sum(nil)
}

// Runtime config is loaded through the already authenticated primary bridge.
// Legacy callers keep working without the new D1 row. The process-local env
// projection is a compatibility layer for the existing isolated adapter;
// no Nightbot config is written to the hosting provider's environment.
func hydrateManagedNightbot(ctx context.Context) (bool, error) {
	root := os.Getenv("AUTH_BRIDGE_SECRET")
	if root == "" || os.Getenv("AUTH_BRIDGE_URL") == "" {
		return false, nil
	}
	u, err := bridgeOrigin(os.Getenv("AUTH_BRIDGE_URL"))
	if err != nil || strings.TrimRight(u.Path, "/") != "/internal/auth" {
		return false, errors.New("invalid primary bridge")
	}
	u.Path = "/internal/runtime-config"
	timeout, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(timeout, http.MethodGet, u.String(), nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+root)
	resp, err := bridgeClient.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return false, errors.New("managed runtime endpoint not yet deployed")
	}
	if resp.StatusCode != http.StatusOK {
		return false, errors.New("runtime configuration unavailable")
	}
	var cfg runtimeSettings
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&cfg); err != nil {
		return false, err
	}
	if cfg.Mode == "legacy" {
		return false, nil
	}
	if cfg.Mode != "managed-v1" || !strongRuntimeRoot(root) || (cfg.NightbotEnabled && !nbEpicID.MatchString(cfg.PrimaryAccountID)) {
		return false, errors.New("invalid managed runtime configuration")
	}
	if !cfg.NightbotEnabled {
		_ = os.Setenv("NIGHTBOT_ENABLED", "false")
		return true, nil
	}
	u.Path = ""
	for _, name := range []string{"NIGHTBOT_ADMIN_API_KEY", "NIGHTBOT_CREDENTIAL_STORE_KEY", "NIGHTBOT_IDENTITY_KEY", "NIGHTBOT_STATS_KEY", "NIGHTBOT_ADAPTER_NONCE_KEY"} {
		_ = os.Setenv(name, hex.EncodeToString(managedKey(root, name)))
	}
	_ = os.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(managedKey(root, "credential-encryption")))
	_ = os.Setenv("NIGHTBOT_ADMIN_ORIGIN", u.String())
	_ = os.Setenv("PRIMARY_EPIC_ACCOUNT_ID", cfg.PrimaryAccountID)
	_ = os.Setenv("NIGHTBOT_SHARED_INSTANCE", "true")
	_ = os.Setenv("NIGHTBOT_ENABLED", "true") // Publish only after every key and pin is set.
	if err := validateSharedNightbotConfig(); err != nil {
		_ = os.Setenv("NIGHTBOT_ENABLED", "false")
		return false, err
	}
	return true, nil
}

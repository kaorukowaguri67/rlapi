package main

import (
	"errors"
	"testing"
	"time"
)

func TestNightbotDedicatedAccountConfiguration(t *testing.T) {
	t.Setenv("NIGHTBOT_EPIC_ACCOUNT_ID", "")
	t.Setenv("NIGHTBOT_EPIC_ACCESS_TOKEN", "")
	t.Setenv("NIGHTBOT_EPIC_ACCESS_EXPIRES_AT", "")
	if _, err := loadNightbotAccountConfig("0123456789abcdef0123456789abcdef"); !errors.Is(err, errNightbotAccountNotConfigured) {
		t.Fatalf("missing credentials: got %v", err)
	}

	t.Setenv("NIGHTBOT_EPIC_ACCOUNT_ID", "0123456789ABCDEF0123456789ABCDEF")
	t.Setenv("NIGHTBOT_EPIC_ACCESS_TOKEN", "dedicated-test-token")
	if _, err := loadNightbotAccountConfig("0123456789abcdef0123456789abcdef"); !errors.Is(err, errNightbotAccountConflict) {
		t.Fatalf("same account: got %v", err)
	}

	if _, err := loadNightbotAccountConfig(""); !errors.Is(err, errNightbotAccountConflict) {
		t.Fatalf("unknown primary account must fail closed: %v", err)
	}

	t.Setenv("NIGHTBOT_EPIC_ACCOUNT_ID", "not-an-epic-id")
	if _, err := loadNightbotAccountConfig("0123456789abcdef0123456789abcdef"); !errors.Is(err, errNightbotAccountInvalid) {
		t.Fatalf("invalid Epic account ID accepted: %v", err)
	}

	t.Setenv("NIGHTBOT_EPIC_ACCOUNT_ID", "fedcba9876543210fedcba9876543210")
	if _, err := loadNightbotAccountConfig("0123456789abcdef0123456789abcdef"); !errors.Is(err, errNightbotAccountExpiry) {
		t.Fatalf("missing expiry accepted: %v", err)
	}
	t.Setenv("NIGHTBOT_EPIC_ACCESS_EXPIRES_AT", time.Now().Add(-time.Minute).UTC().Format(time.RFC3339))
	if _, err := loadNightbotAccountConfig("0123456789abcdef0123456789abcdef"); !errors.Is(err, errNightbotAccountExpiry) {
		t.Fatalf("expired token accepted: %v", err)
	}
	t.Setenv("NIGHTBOT_EPIC_ACCESS_EXPIRES_AT", time.Now().Add(time.Hour).UTC().Format(time.RFC3339))
	cfg, err := loadNightbotAccountConfig("0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatalf("separate account rejected: %v", err)
	}
	if cfg.AccountID != "fedcba9876543210fedcba9876543210" || cfg.AccessToken != "dedicated-test-token" {
		t.Fatal("dedicated credentials not returned")
	}
}

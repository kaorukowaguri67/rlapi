package main

import (
	"errors"
	"testing"
)

func TestNightbotDedicatedAccountConfiguration(t *testing.T) {
	t.Setenv("NIGHTBOT_EPIC_ACCOUNT_ID", "")
	t.Setenv("NIGHTBOT_EPIC_ACCESS_TOKEN", "")
	if _, err := loadNightbotAccountConfig("primary"); !errors.Is(err, errNightbotAccountNotConfigured) {
		t.Fatalf("missing credentials: got %v", err)
	}

	t.Setenv("NIGHTBOT_EPIC_ACCOUNT_ID", "PRIMARY")
	t.Setenv("NIGHTBOT_EPIC_ACCESS_TOKEN", "dedicated-test-token")
	if _, err := loadNightbotAccountConfig("primary"); !errors.Is(err, errNightbotAccountConflict) {
		t.Fatalf("same account: got %v", err)
	}

	if _, err := loadNightbotAccountConfig(""); !errors.Is(err, errNightbotAccountConflict) {
		t.Fatalf("unknown primary account must fail closed: %v", err)
	}

	t.Setenv("NIGHTBOT_EPIC_ACCOUNT_ID", "nightbot-secondary")
	cfg, err := loadNightbotAccountConfig("primary")
	if err != nil {
		t.Fatalf("separate account rejected: %v", err)
	}
	if cfg.AccountID != "nightbot-secondary" || cfg.AccessToken != "dedicated-test-token" {
		t.Fatal("dedicated credentials not returned")
	}
}

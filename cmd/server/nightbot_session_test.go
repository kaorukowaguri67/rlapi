package main

import (
	"errors"
	"testing"
	"time"
)

func TestNightbotSessionRejectsMissingOrExpiredCredentials(t *testing.T) {
	var s nightbotSession
	if err := s.connect(nightbotAccountConfig{}); !errors.Is(err, errNightbotAccountNotConfigured) {
		t.Fatalf("missing credentials: %v", err)
	}
	cfg := nightbotAccountConfig{
		AccountID:   "fedcba9876543210fedcba9876543210",
		AccessToken: "test-token",
		ExpiresAt:   time.Now().Add(-time.Minute),
	}
	if err := s.connect(cfg); !errors.Is(err, errNightbotSessionExpired) {
		t.Fatalf("expired credentials: %v", err)
	}
	if s.rpc != nil || s.accountID != "" {
		t.Fatal("rejected credentials must not create a session")
	}
	s.close()
}

package main

import (
	"errors"
	"testing"
	"time"
)

func TestNightbotSessionRejectsMissingOrExpiredCredentials(t *testing.T) {
	var s nightbotSession
	if err := s.connect(nightbotAccountConfig{}, "0123456789abcdef0123456789abcdef"); !errors.Is(err, errNightbotAccountNotConfigured) {
		t.Fatalf("missing credentials: %v", err)
	}
	cfg := nightbotAccountConfig{
		AccountID:   "fedcba9876543210fedcba9876543210",
		AccessToken: "test-token",
		ExpiresAt:   time.Now().Add(-time.Minute),
	}
	if err := s.connect(cfg, "0123456789abcdef0123456789abcdef"); !errors.Is(err, errNightbotSessionExpired) {
		t.Fatalf("expired credentials: %v", err)
	}
	if s.rpc != nil || s.accountID != "" {
		t.Fatal("rejected credentials must not create a session")
	}
	s.close()
}

func TestNightbotSessionRejectsPrimaryAccountReuse(t *testing.T) {
	var s nightbotSession
	cfg := nightbotAccountConfig{
		AccountID:   "fedcba9876543210fedcba9876543210",
		AccessToken: "test-token",
		ExpiresAt:   time.Now().Add(time.Hour),
	}
	for _, primary := range []string{"", "invalid", "FEDCBA9876543210FEDCBA9876543210"} {
		if err := s.connect(cfg, primary); !errors.Is(err, errNightbotAccountConflict) {
			t.Fatalf("primary account %q: expected conflict, got %v", primary, err)
		}
		if s.rpc != nil || s.accountID != "" {
			t.Fatal("rejected credentials must not create a session")
		}
	}
}

func TestNightbotSessionInvalidatesStaleStateOnRejectedRotation(t *testing.T) {
	var s nightbotSession
	s.accountID = "fedcba9876543210fedcba9876543210"
	s.expiresAt = time.Now().Add(time.Hour)
	if err := s.connect(nightbotAccountConfig{}, "0123456789abcdef0123456789abcdef"); !errors.Is(err, errNightbotAccountNotConfigured) {
		t.Fatalf("expected missing credentials, got %v", err)
	}
	if s.accountID != "" || !s.expiresAt.IsZero() || s.rpc != nil {
		t.Fatal("rejected rotation retained stale session state")
	}
}

func TestNightbotSessionUsableFailsClosedWithoutRPC(t *testing.T) {
	var s nightbotSession
	s.accountID = "fedcba9876543210fedcba9876543210"
	s.expiresAt = time.Now().Add(time.Hour)
	if s.usable("0123456789abcdef0123456789abcdef") {
		t.Fatal("session without RPC must not be usable")
	}
}

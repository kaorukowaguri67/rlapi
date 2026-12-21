package main

import (
	"errors"
	"testing"
	"time"
)

func TestNightbotSessionRejectsMissingOrExpiredCredentials(t *testing.T) {
	var s nightbotSession
	if err := s.connect(nightbotAccountConfig{}, time.Now().Add(time.Hour)); !errors.Is(err, errNightbotAccountNotConfigured) {
		t.Fatalf("missing credentials: %v", err)
	}
	cfg := nightbotAccountConfig{
		AccountID:   "fedcba9876543210fedcba9876543210",
		AccessToken: "test-token",
	}
	if err := s.connect(cfg, time.Now().Add(-time.Minute)); !errors.Is(err, errNightbotSessionExpired) {
		t.Fatalf("expired credentials: %v", err)
	}
	if s.rpc != nil || s.accountID != "" {
		t.Fatal("rejected credentials must not create a session")
	}
	s.close()
}

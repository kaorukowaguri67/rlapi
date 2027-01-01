package main

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/dank/rlapi"
)

var errNightbotSessionExpired = errors.New("dedicated Nightbot session expired")

// nightbotSession owns a separate PsyNet connection. It must never reference
// App.rpc, App.mu, or the website's refresh credentials.
type nightbotSession struct {
	mu        sync.Mutex
	rpc       *rlapi.PsyNetRPC
	accountID string
	expiresAt time.Time
}

func (s *nightbotSession) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rpc != nil {
		_ = s.rpc.Close()
		s.rpc = nil
	}
	s.accountID = ""
	s.expiresAt = time.Time{}
}

// validateNightbotSessionCredentials checks dedicated credentials without
// accessing the primary website connection or its refresh credentials.
func validateNightbotSessionCredentials(cfg nightbotAccountConfig, primaryAccountID string) error {
	if !nightbotAccountIDPattern.MatchString(cfg.AccountID) || strings.TrimSpace(cfg.AccessToken) == "" {
		return errNightbotAccountNotConfigured
	}
	if !nightbotAccountIDPattern.MatchString(strings.TrimSpace(primaryAccountID)) || strings.EqualFold(cfg.AccountID, strings.TrimSpace(primaryAccountID)) {
		return errNightbotAccountConflict
	}
	if !time.Now().Add(30 * time.Second).Before(cfg.ExpiresAt) {
		return errNightbotSessionExpired
	}
	return nil
}

func (s *nightbotSession) connect(cfg nightbotAccountConfig, primaryAccountID string) error {
	return s.connectContext(context.Background(), cfg, primaryAccountID)
}
func (s *nightbotSession) connectContext(ctx context.Context, cfg nightbotAccountConfig, primaryAccountID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	// Invalidate the old session before checking replacement credentials.
	// A rejected rotation must never leave an earlier connection usable.
	if s.rpc != nil {
		_ = s.rpc.Close()
		s.rpc = nil
	}
	s.accountID = ""
	s.expiresAt = time.Time{}
	if err := validateNightbotSessionCredentials(cfg, primaryAccountID); err != nil {
		return err
	}
	psynet := rlapi.NewSessionPsyNet(ctx)
	version := os.Getenv("RL_GAME_VERSION")
	feature := os.Getenv("RL_FEATURE_SET")
	secret := os.Getenv("RL_BUILD_SECRET")
	if version != "" || feature != "" || secret != "" {
		if version == "" || feature == "" || secret == "" {
			return errors.New("incomplete PsyNet build configuration")
		}
		psynet.SetVersion(version, feature)
		psynet.SetBuildSecret(secret)
	}
	rpc, err := psynet.AuthPlayer(cfg.AccessToken, cfg.AccountID, "")
	if err != nil {
		return err
	}
	s.rpc = rpc
	s.accountID = cfg.AccountID
	s.expiresAt = cfg.ExpiresAt
	return nil
}

// usable reports whether the dedicated connection is valid for a new request.
// An expired connection is closed immediately and must not be reused.
func (s *nightbotSession) usable(primaryAccountID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rpc == nil {
		return false
	}
	if !nightbotAccountIDPattern.MatchString(strings.TrimSpace(primaryAccountID)) ||
		strings.EqualFold(s.accountID, strings.TrimSpace(primaryAccountID)) ||
		!time.Now().Add(30*time.Second).Before(s.expiresAt) {
		_ = s.rpc.Close()
		s.rpc = nil
		s.accountID = ""
		s.expiresAt = time.Time{}
		return false
	}
	return true
}

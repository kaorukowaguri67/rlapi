package main

import (
	"errors"
	"os"
	"regexp"
	"strings"
	"time"
)

// nightbotAccountConfig describes an independently authorized Epic account.
// The main site's credentials must never be used as a fallback.
type nightbotAccountConfig struct {
	AccountID   string
	AccessToken string
	ExpiresAt   time.Time
}

var nightbotAccountIDPattern = regexp.MustCompile(`^[a-fA-F0-9]{32}$`)
var errNightbotAccountInvalid = errors.New("dedicated Nightbot Epic account ID invalid")
var errNightbotAccountNotConfigured = errors.New("dedicated Nightbot account not configured")
var errNightbotAccountConflict = errors.New("Nightbot account must differ from primary website account")
var errNightbotAccountExpiry = errors.New("dedicated Nightbot token expiry invalid or too close")

func loadNightbotAccountConfig(primaryAccountID string) (nightbotAccountConfig, error) {
	accountID := strings.TrimSpace(os.Getenv("NIGHTBOT_EPIC_ACCOUNT_ID"))
	accessToken := strings.TrimSpace(os.Getenv("NIGHTBOT_EPIC_ACCESS_TOKEN"))
	if accountID == "" || accessToken == "" {
		return nightbotAccountConfig{}, errNightbotAccountNotConfigured
	}
	if !nightbotAccountIDPattern.MatchString(accountID) {
		return nightbotAccountConfig{}, errNightbotAccountInvalid
	}
	if !nightbotAccountIDPattern.MatchString(strings.TrimSpace(primaryAccountID)) || strings.EqualFold(accountID, strings.TrimSpace(primaryAccountID)) {
		return nightbotAccountConfig{}, errNightbotAccountConflict
	}
	expiresAt, err := time.Parse(time.RFC3339, strings.TrimSpace(os.Getenv("NIGHTBOT_EPIC_ACCESS_EXPIRES_AT")))
	if err != nil || !time.Now().Add(30*time.Second).Before(expiresAt) {
		return nightbotAccountConfig{}, errNightbotAccountExpiry
	}
	// Access tokens are short-lived. A dedicated credential manager must own
	// rotation and persistence, never the primary website's auth lifecycle.
	return nightbotAccountConfig{AccountID: accountID, AccessToken: accessToken, ExpiresAt: expiresAt}, nil
}

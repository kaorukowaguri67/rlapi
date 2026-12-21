package main

import (
	"errors"
	"os"
	"strings"
)

// nightbotAccountConfig describes an independently authorized Epic account.
// The main site's credentials must never be used as a fallback.
type nightbotAccountConfig struct {
	AccountID   string
	AccessToken string
}

var errNightbotAccountNotConfigured = errors.New("dedicated Nightbot account not configured")
var errNightbotAccountConflict = errors.New("Nightbot account must differ from primary website account")

func loadNightbotAccountConfig(primaryAccountID string) (nightbotAccountConfig, error) {
	accountID := strings.TrimSpace(os.Getenv("NIGHTBOT_EPIC_ACCOUNT_ID"))
	accessToken := strings.TrimSpace(os.Getenv("NIGHTBOT_EPIC_ACCESS_TOKEN"))
	if accountID == "" || accessToken == "" {
		return nightbotAccountConfig{}, errNightbotAccountNotConfigured
	}
	if strings.TrimSpace(primaryAccountID) == "" || strings.EqualFold(accountID, strings.TrimSpace(primaryAccountID)) {
		return nightbotAccountConfig{}, errNightbotAccountConflict
	}
	// An access token is intentionally short-lived. The eventual dedicated
	// credential manager must own refresh rotation and durable persistence;
	// never borrow the main website's refresh token or login session.
	return nightbotAccountConfig{AccountID: accountID, AccessToken: accessToken}, nil
}

package main

import (
	"errors"
	"os"
	"regexp"
	"strings"
)

// nightbotAccountConfig describes an independently authorized Epic account.
// The main site's credentials must never be used as a fallback.
type nightbotAccountConfig struct {
	AccountID   string
	AccessToken string
}

var nightbotAccountIDPattern = regexp.MustCompile(`^[a-fA-F0-9]{32}package main

import (
	"errors"
	"os"
	"regexp"
	"strings"
)

// nightbotAccountConfig describes an independently authorized Epic account.
// The main site's credentials must never be used as a fallback.
type nightbotAccountConfig struct {
	AccountID   string
	AccessToken string
}

)
var errNightbotAccountInvalid = errors.New("dedicated Nightbot Epic account ID invalid")

var errNightbotAccountNotConfigured = errors.New("dedicated Nightbot account not configured")
var errNightbotAccountConflict = errors.New("Nightbot account must differ from primary website account")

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
	// An access token is intentionally short-lived. The eventual dedicated
	// credential manager must own refresh rotation and durable persistence;
	// never borrow the main website's refresh token or login session.
	return nightbotAccountConfig{AccountID: accountID, AccessToken: accessToken}, nil
}

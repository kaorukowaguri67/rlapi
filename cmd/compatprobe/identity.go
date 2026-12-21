package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"regexp"
	"strings"
)

var epicID = regexp.MustCompile("^[0-9a-fA-F]{32}$")
var fingerprint = regexp.MustCompile("^[0-9a-f]{64}$")

// Compare against independently provisioned account fingerprints. This only
// checks the configured identity. It cannot authenticate a ticket offline.
func checkIdentity(id, approved, production string) error {
	if !epicID.MatchString(id) || !fingerprint.MatchString(approved) || !fingerprint.MatchString(production) {
		return errors.New("missing or malformed probe identity configuration")
	}
	digest := sha256.Sum256([]byte(strings.ToLower(id)))
	if approved == production || hex.EncodeToString(digest[:]) != approved {
		return errors.New("probe identity is not independently approved and distinct")
	}
	return nil
}

func checkConfiguredIdentity() error {
	return checkIdentity(os.Getenv("PROBE_EPIC_ACCOUNT_ID"), os.Getenv("PROBE_APPROVED_ID_SHA256"), os.Getenv("PRODUCTION_EPIC_ID_SHA256"))
}

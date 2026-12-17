package main

import (
	"testing"

	"github.com/dank/rlapi"
)

func TestRotatedTokenPreservesEstablishedIdentity(t *testing.T) {
	app := App{accountID: "original", accessToken: "old-access", refreshToken: "old-refresh"}
	token := &rlapi.EOSTokenResponse{AccountID: "different", AccessToken: "new-access", RefreshToken: "new-refresh"}
	if app.installTokenLocked(token) == nil {
		t.Fatal("accepted an unexpected account")
	}
	if app.accountID != "original" || app.accessToken != "old-access" || app.refreshToken != "old-refresh" || app.persistPending {
		t.Fatal("modified credentials on identity mismatch")
	}
}

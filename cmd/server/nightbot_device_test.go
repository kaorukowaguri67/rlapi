package main

import (
	"context"
	"encoding/json"
	"github.com/dank/rlapi"
	"strings"
	"testing"
	"time"
)

func TestNightbotDeviceCodeValidationAndIsolation(t *testing.T) {
	primary, dedicated := strings.Repeat("a", 32), strings.Repeat("b", 32)
	d := &rlapi.DeviceAuthResponse{UserCode: "ABCD-1234", DeviceCode: "private-device-code", VerificationURI: "https://www.epicgames.com/activate", ExpiresIn: 600, Interval: 5}
	if !validNightbotDevice(d) {
		t.Fatal("valid Epic device rejected")
	}
	d.VerificationURI = "https://www.epicgames.com.evil.example/activate"
	if validNightbotDevice(d) {
		t.Fatal("untrusted verification destination")
	}
	d.VerificationURI = "https://www.epicgames.com/activate"
	token := &rlapi.EOSTokenResponse{AccountID: dedicated, AccessToken: "private-access", RefreshToken: "private-refresh", ExpiresAt: time.Now().Add(time.Hour).Format(time.RFC3339)}
	if _, err := verifiedNightbotEOS(token, dedicated, primary); err != nil {
		t.Fatal(err)
	}
	if _, err := verifiedNightbotEOS(token, dedicated, dedicated); err != nil {
		t.Fatal("primary account rejected")
	}
	shared := rlapi.EpicDeviceAuth{AccountID: primary, NightbotUsePrimary: true}
	if !validStoredNightbotCredential(shared) {
		t.Fatal("primary account reference rejected")
	}
	shared.EOSRefreshToken = "must-not-store"
	if validStoredNightbotCredential(shared) {
		t.Fatal("shared credential must not contain a token")
	}
	eos := rlapi.EpicDeviceAuth{AccountID: dedicated, EOSRefreshToken: "private-refresh"}
	if !validStoredNightbotCredential(eos) {
		t.Fatal("EOS credential rejected")
	}
	eos.RefreshToken = "legacy"
	if validStoredNightbotCredential(eos) {
		t.Fatal("mixed credential accepted")
	}
	var state nightbotAuthorizationState
	state.reset("start")
	gen, _, ok := state.consume("start", "device_start")
	if !ok {
		t.Fatal("start rejected")
	}
	_, cancel := context.WithCancel(context.Background())
	defer cancel()
	flow := &nightbotDeviceFlow{generation: gen, cancel: cancel, nonce: "flow", userCode: "ABCD", verificationURL: d.VerificationURI, status: "awaiting_authorization", expires: time.Now().Add(time.Minute)}
	state.device = flow
	snap := state.deviceSnapshot()
	if snap["user_code"] != "ABCD" {
		t.Fatal("code absent")
	}
	state.finishDevice(flow, token, nil, primary, primary)
	snap = state.deviceSnapshot()
	raw, _ := json.Marshal(snap)
	if snap["status"] != "confirmation_required" || snap["account_id"] != dedicated || strings.Contains(string(raw), "private-") {
		t.Fatal("wrong preview or token leak")
	}
	if _, _, ok = state.consume("wrong", "confirm"); ok {
		t.Fatal("wrong nonce accepted")
	}
	if _, pending, ok := state.consume("flow", "confirm"); !ok || pending.eos.RefreshToken != "private-refresh" {
		t.Fatal("confirmed credential not retained")
	}
	if _, _, ok = state.consume("flow", "confirm"); ok {
		t.Fatal("confirmation replay")
	}
	state.reset("next")
	gen, _, _ = state.consume("next", "device_start")
	flow = &nightbotDeviceFlow{generation: gen, cancel: cancel, nonce: "other", status: "awaiting_authorization", expires: time.Now().Add(time.Minute)}
	state.device = flow
	if !state.cancelDevice("other") {
		t.Fatal("cancel rejected")
	}
	state.finishDevice(flow, token, nil, primary, primary)
	if state.deviceSnapshot()["status"] != "idle" {
		t.Fatal("cancelled poll resurrected")
	}
	state.reset("last")
	gen, _, _ = state.consume("last", "device_start")
	flow = &nightbotDeviceFlow{generation: gen, cancel: cancel, nonce: "mismatch", status: "awaiting_authorization", expires: time.Now().Add(time.Minute)}
	state.device = flow
	state.finishDevice(flow, token, nil, primary, dedicated)
	if state.deviceSnapshot()["error"] != "account_mismatch" || state.pending != nil {
		t.Fatal("changed primary accepted")
	}
	state.cancelDevice("mismatch")
	state.reset("shared")
	gen, _, _ = state.consume("shared", "device_start")
	flow = &nightbotDeviceFlow{generation: gen, cancel: cancel, nonce: "shared-flow", status: "awaiting_authorization", expires: time.Now().Add(time.Minute)}
	state.device = flow
	token.AccountID = primary
	state.finishDevice(flow, token, nil, primary, primary)
	snap = state.deviceSnapshot()
	if snap["status"] != "confirmation_required" || snap["shared_primary"] != true || snap["account_id"] != primary {
		t.Fatal("main account should be selectable")
	}
	state.cancelDevice("shared-flow")
}

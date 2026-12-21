package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestSessionStandbyAndRenewalOutage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		switch body["action"] {
		case "session-acquire":
			w.WriteHeader(409)
		case "session-renew":
			if body["lease"] == "revoked" {
				w.WriteHeader(409)
				return
			}
			w.WriteHeader(503)
		case "session-release":
			json.NewEncoder(w).Encode(map[string]bool{"success": true})
		default:
			t.Error("unexpected credential operation")
			w.WriteHeader(400)
		}
	}))
	defer server.Close()
	t.Setenv("AUTH_BRIDGE_URL", server.URL)
	t.Setenv("AUTH_BRIDGE_SECRET", "fixture")
	a := &App{refreshToken: "fixture"}
	a.session.enabled = true
	if a.ensureAuthLocked() != errStandby || a.manualRequired {
		t.Fatal("standby attempted authentication")
	}
	a.session = sessionOwnership{enabled: true, id: "owner", until: time.Now().Add(20 * time.Second)}
	if a.ownSessionLocked(0) != nil {
		t.Fatal("transient failure discarded valid session")
	}
	if a.ownSessionLocked(75*time.Second) != errStandby {
		t.Fatal("late reconnect allowed")
	}
	a.session.until = time.Now().Add(-time.Second)
	if a.ownSessionLocked(0) != errStandby || a.session.id != "" {
		t.Fatal("expired session reused")
	}
	a.session = sessionOwnership{enabled: true, id: "revoked", until: time.Now().Add(40 * time.Second)}
	if a.ownSessionLocked(0) != errStandby || a.session.id != "" {
		t.Fatal("explicit lease loss ignored")
	}
	a.session.id = "owner"
	a.releaseSessionLocked()
	if a.session.id != "" || !a.session.until.IsZero() {
		t.Fatal("shutdown retained ownership")
	}
}

func TestSessionLossInvalidatesDeviceFlow(t *testing.T) {
	for _, state := range []string{"starting", "awaiting_authorization", "processing"} {
		t.Run(state, func(t *testing.T) {
			a := &App{authState: state, session: sessionOwnership{enabled: true, id: "old", until: time.Now().Add(-time.Second), retry: time.Now().Add(time.Minute)}}
			if a.ownSessionLocked(0) != errStandby {
				t.Fatal("lost owner must stand by")
			}
			if a.authState != "recovering" || a.deviceAuthResult != "session_lost" {
				t.Fatal("device authorization survived a session change")
			}
		})
	}
}

func TestShutdownWaitsForInflightRotation(t *testing.T) {
	f := &leaseFixture{saved: "original", account: "owner"}
	bridgeFixture(t, f)
	a := &App{accountID: "owner", refreshToken: "original"}
	a.stopping.Store(true)
	a.mu.Lock()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- a.drainAuth(ctx) }()
	select {
	case <-done:
		a.mu.Unlock()
		t.Fatal("shutdown abandoned an in-flight rotation")
	case <-time.After(60 * time.Millisecond):
	}
	a.refreshToken = "replacement"
	a.pendingPrevious = "original"
	a.persistPending = true
	a.persistRetry = time.Now().Add(time.Minute)
	a.mu.Unlock()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if saved, active, commits := f.snapshot(); saved != "replacement" || active != "" || commits != 1 {
		t.Fatal("final rotation did not persist exactly once")
	}
}

func TestShutdownLockWaitHonorsDeadline(t *testing.T) {
	a := new(App)
	a.mu.Lock()
	defer a.mu.Unlock()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if a.drainAuth(ctx) != context.Canceled {
		t.Fatal("ignored drain deadline")
	}
}

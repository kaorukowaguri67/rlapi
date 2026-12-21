package main

import (
	"context"
	"testing"
	"time"
)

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

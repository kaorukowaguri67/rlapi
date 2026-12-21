package main

import (
	"context"
	"errors"
	"time"
)

// Share the HTTP drain deadline while waiting for an in-flight rotation.
// A single failed TryLock used to skip the final persistence attempt entirely.
func (a *App) drainAuth(ctx context.Context) error {
	if !a.mu.TryLock() {
		ticker := time.NewTicker(25 * time.Millisecond)
		defer ticker.Stop()
		for !a.mu.TryLock() {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-ticker.C:
			}
		}
	}
	defer a.mu.Unlock()
	if a.persistPending {
		a.persistRetry = time.Time{}
		saveCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		a.persistLockedContext(saveCtx)
		cancel()
	}
	if a.rpc != nil {
		_ = a.rpc.Close()
		a.rpc = nil
	}
	if a.persistPending {
		return errors.New("credential persistence unconfirmed")
	}
	return nil
}

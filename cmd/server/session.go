package main

import (
	"context"
	"errors"
	"time"
)

// Protected by App.mu. D1 grants 120 seconds. Count from request start
// and stop locally 15 seconds early, even when App.mu is busy.
type sessionOwnership struct {
	enabled      bool
	id           string
	until, retry time.Time
	watchdog     *time.Timer
}

var errStandby = errors.New("waiting for PsyNet session ownership")

func (a *App) armSessionLocked() {
	s := &a.session
	if s.watchdog != nil {
		s.watchdog.Stop()
		s.watchdog = nil
	}
	if rpc := a.rpc; s.enabled && rpc != nil {
		s.watchdog = time.AfterFunc(time.Until(s.until), func() { _ = rpc.Close() })
	}
}

// A device grant is valid only for the owner that started it. Never
// reacquire a session on behalf of a delayed OAuth response.
func (a *App) invalidateDeviceLocked() {
	if a.deviceCancel != nil {
		a.deviceCancel()
		a.deviceCancel = nil
	}
	switch a.authState {
	case "starting", "awaiting_authorization", "processing":
		a.device = nil
		a.deviceDeadline = time.Time{}
		a.deviceAuthResult = "session_lost"
		a.authState = "recovering"
		a.authError = "Session ownership changed. Check authentication before retrying."
	}
}

func (a *App) currentDeviceOwnerLocked(owner string) bool {
	if a.session.id != owner {
		return false
	}
	if a.stopping.Load() || (a.session.enabled && (owner == "" || !time.Now().Before(a.session.until))) {
		a.invalidateDeviceLocked()
		return false
	}
	return true
}

func (a *App) ownSessionLocked(minimum time.Duration) error {
	s := &a.session
	if a.stopping.Load() {
		return errStandby
	}
	if !s.enabled {
		return nil
	}
	now := time.Now()
	if !now.Before(s.until) {
		if s.id != "" {
			a.invalidateDeviceLocked()
		}
		if a.rpc != nil {
			_ = a.rpc.Close()
			a.rpc = nil
		}
		a.armSessionLocked()
		s.id = ""
	}
	if now.Before(s.until.Add(-80 * time.Second)) {
		return nil
	}
	if !now.Before(s.retry) {
		action := "session-acquire"
		if s.id != "" {
			action = "session-renew"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		result, err := credentialLeaseRequestContext(ctx, map[string]string{"action": action, "lease": s.id})
		s.retry = time.Now().Add(5 * time.Second)
		if errors.Is(err, errStandby) {
			a.invalidateDeviceLocked()
			s.until = time.Time{}
			s.id = ""
			if a.rpc != nil {
				_ = a.rpc.Close()
				a.rpc = nil
			}
			a.armSessionLocked()
			return errStandby
		}
		if err == nil && (s.id != "" || result.Lease != "") {
			if s.id == "" {
				s.id = result.Lease
			}
			s.until = now.Add(105 * time.Second)
			a.armSessionLocked()
		}
	}
	if a.stopping.Load() || time.Until(s.until) <= minimum {
		return errStandby
	}
	return nil
}

func (a *App) releaseSessionLocked() {
	s := &a.session
	if s.id == "" {
		return
	}
	a.invalidateDeviceLocked()
	a.armSessionLocked() // shutdown already detached the socket
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, _ = credentialLeaseRequestContext(ctx, map[string]string{"action": "session-release", "lease": s.id})
	s.id = ""
	s.until = time.Time{}
}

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
	a.releaseSessionLocked()
	if a.persistPending {
		return errors.New("credential persistence unconfirmed")
	}
	return nil
}

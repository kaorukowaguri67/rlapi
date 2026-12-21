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
	a.armSessionLocked() // shutdown already detached the socket
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, _ = credentialLeaseRequestContext(ctx, map[string]string{"action": "session-release", "lease": s.id})
	s.id = ""
	s.until = time.Time{}
}

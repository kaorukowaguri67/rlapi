package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"sync"
	"time"

	"github.com/dank/rlapi"
)

// D1 grants 60 seconds. Count from before dispatch, leave room for
// bridge timeouts and never resume a locally expired generation.
type botLease struct {
	owner, fence string
	ctx          context.Context
	cancel       context.CancelFunc
	mu           sync.Mutex
	deadline     time.Time
	rpc          *rlapi.PsyNetRPC
	admissionErr error
}

func acquireBotLease() (*botLease, error) {
	var nonce [32]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return nil, errNightbotStore
	}
	l := &botLease{owner: hex.EncodeToString(nonce[:])}
	l.ctx, l.cancel = context.WithCancel(context.Background())
	if !l.check("acquire") {
		if l.admissionErr != nil {
			return nil, l.admissionErr
		}
		return nil, errNightbotStore
	}
	go l.heartbeat()
	return l, nil
}

func (l *botLease) heartbeat() {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-l.ctx.Done():
			return
		case <-ticker.C:
			l.mu.Lock()
			disconnected := l.rpc != nil && !l.rpc.IsConnected()
			l.mu.Unlock()
			if disconnected {
				return
			}
			if !l.check("renew") {
				return
			}
		}
	}
}

func (l *botLease) check(action string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	start := time.Now()
	if l.ctx.Err() != nil {
		return false
	}
	if action == "acquire" || start.Before(l.deadline) {
		_, err := l.request("PATCH", action, nil)
		if action == "acquire" {
			l.admissionErr = err
		}
		if err == nil && time.Since(start) < 6*time.Second {
			if action == "renew" || action == "acquire" {
				l.deadline = start.Add(45 * time.Second)
			}
			return true
		}
	}
	l.cancel()
	if l.rpc != nil {
		_ = l.rpc.Close()
	}
	return false
}

func (l *botLease) attach(rpc *rlapi.PsyNetRPC) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.ctx.Err() != nil || !time.Now().Before(l.deadline) {
		_ = rpc.Close()
		return false
	}
	l.rpc = rpc
	return true
}

// Clean handoff releases immediately. An uncertain outcome leaves the durable
// armed interlock for the isolated Worker to expire through its cooldown.
func (l *botLease) finish(clean bool) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	defer l.cancel()
	if !clean || l.ctx.Err() != nil || !time.Now().Before(l.deadline) {
		return false
	}
	_, err := l.request("PATCH", "release", nil)
	return err == nil
}

// retire records a bounded shared backoff without extending ownership. For an
// uncertain socket the Worker retains armed=1 and adds its quarantine window.
func (l *botLease) retire(action string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	defer l.cancel()
	if l.ctx.Err() != nil || !time.Now().Before(l.deadline) {
		return false
	}
	_, err := l.request("PATCH", action, nil)
	return err == nil
}

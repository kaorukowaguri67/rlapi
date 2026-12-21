package main

import (
	"net/http"
	"sync"
	"time"
)

var nightbotSlots = make(chan struct{}, 3)
var nightbotBudget = struct {
	sync.Mutex
	window time.Time
	used   int
}{}

// A bounded local safety budget. Distributed limits remain the gateway's responsibility.
func acquireNightbotBudget(w http.ResponseWriter) (func(), bool) {
	select {
	case nightbotSlots <- struct{}{}:
	default:
		w.Header().Set("Retry-After", "2")
		http.Error(w, "Nightbot busy", http.StatusTooManyRequests)
		return nil, false
	}
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { <-nightbotSlots }) }
	nightbotBudget.Lock()
	now := time.Now()
	if now.Sub(nightbotBudget.window) >= time.Minute {
		nightbotBudget.window = now
		nightbotBudget.used = 0
	}
	if nightbotBudget.used >= 20 {
		nightbotBudget.Unlock()
		release()
		w.Header().Set("Retry-After", "60")
		http.Error(w, "Nightbot request quota exceeded", http.StatusTooManyRequests)
		return nil, false
	}
	nightbotBudget.used++
	nightbotBudget.Unlock()
	return release, true
}

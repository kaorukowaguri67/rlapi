package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestNightbotBudgetConcurrencyAndQuota(t *testing.T) {
	nightbotBudget.Lock()
	nightbotBudget.window = time.Now()
	nightbotBudget.used = 0
	nightbotBudget.Unlock()
	var releases []func()
	for i := 0; i < 3; i++ {
		rec := httptest.NewRecorder()
		release, ok := acquireNightbotBudget(rec)
		if !ok {
			t.Fatalf("slot %d rejected: %d", i, rec.Code)
		}
		releases = append(releases, release)
	}
	rejected := httptest.NewRecorder()
	if release, ok := acquireNightbotBudget(rejected); ok {
		release()
		t.Fatal("expected concurrency rejection")
	}
	if rejected.Code != http.StatusTooManyRequests {
		t.Fatalf("unexpected status %d", rejected.Code)
	}
	for _, release := range releases {
		release()
	}
	nightbotBudget.Lock()
	if nightbotBudget.used != 3 {
		t.Errorf("rejected concurrency request consumed budget: %d", nightbotBudget.used)
	}
	nightbotBudget.used = 20
	nightbotBudget.Unlock()
	rec := httptest.NewRecorder()
	if release, ok := acquireNightbotBudget(rec); ok {
		release()
		t.Fatal("expected quota rejection")
	}
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("unexpected quota status %d", rec.Code)
	}
}

func TestNightbotSlotReleaseIsIdempotent(t *testing.T) {
	nightbotBudget.Lock()
	nightbotBudget.window = time.Now()
	nightbotBudget.used = 0
	nightbotBudget.Unlock()
	rec := httptest.NewRecorder()
	release, ok := acquireNightbotBudget(rec)
	if !ok {
		t.Fatalf("failed to acquire: %d", rec.Code)
	}
	release()
	release()
	var releases []func()
	for i := 0; i < 3; i++ {
		r := httptest.NewRecorder()
		done, ok := acquireNightbotBudget(r)
		if !ok {
			t.Fatalf("slot %d unavailable after double release: %d", i, r.Code)
		}
		releases = append(releases, done)
	}
	r := httptest.NewRecorder()
	if done, ok := acquireNightbotBudget(r); ok {
		done()
		t.Fatal("double release allowed fourth concurrent request")
	}
	for _, done := range releases {
		done()
	}
}

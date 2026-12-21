package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"sync"
	"testing"
	"time"
)

// Exercise two real Go clients against the Worker with a private SQLite DB.
// No Epic client is configured. Only synthetic credentials cross loopback.
func TestSessionWorkerTakeover(t *testing.T) {
	if err := exec.Command("node", "-e", "require('node:sqlite')").Run(); err != nil {
		t.Skip("requires Node with node:sqlite")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "testdata/session-worker.mjs")
	cmd.Env = []string{"NODE_NO_WARNINGS=1"}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		in.Close()
		if err := cmd.Wait(); err != nil {
			t.Error(err)
		}
	}()
	scanner := bufio.NewScanner(out)
	var mu sync.Mutex
	send := func(line string) []byte {
		mu.Lock()
		defer mu.Unlock()
		if _, err := fmt.Fprintln(in, line); err != nil || !scanner.Scan() {
			t.Error("fixture failed")
			return nil
		}
		return []byte(scanner.Text())
	}
	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/internal/auth-lease" || r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("unexpected bridge request")
			w.WriteHeader(400)
			return
		}
		body, _ := io.ReadAll(r.Body)
		var response struct {
			Status int
			Body   json.RawMessage
		}
		if json.Unmarshal(send(string(body)), &response) != nil || response.Status == 0 {
			w.WriteHeader(500)
			return
		}
		w.WriteHeader(response.Status)
		w.Write(response.Body)
	}))
	defer bridge.Close()
	t.Setenv("AUTH_BRIDGE_URL", bridge.URL)
	t.Setenv("AUTH_BRIDGE_SECRET", "fixture")
	a, b := new(App), new(App)
	a.session.enabled, b.session.enabled = true, true
	claim := func(app *App) error { app.session.retry = time.Time{}; return app.ownSessionLocked(0) }
	if claim(a) != nil || claim(b) != errStandby {
		t.Fatal("initial exclusion failed")
	}
	first := a.session.id
	a.session.until = time.Now().Add(time.Second)
	if claim(a) != nil || a.session.id != first || time.Until(a.session.until) < time.Minute {
		t.Fatal("renewal failed")
	}
	if err := a.acquireRotationLocked(); err != nil {
		t.Fatal(err)
	}
	a.pendingPrevious, a.refreshToken, a.persistPending = a.refreshToken, "rotated", true
	a.persistLocked()
	if a.persistPending {
		t.Fatal("commit not acknowledged")
	}
	a.releaseSessionLocked()
	if claim(b) != nil || b.acquireRotationLocked() != nil || b.refreshToken != "rotated" {
		t.Fatal("successor did not recover committed credential")
	}
	b.releaseRotationLocked()
	poll, stop := context.WithCancel(ctx)
	defer stop()
	b.deviceCancel, b.authState = stop, "processing"
	old := b.session.id
	send("expire")
	if claim(a) != nil {
		t.Fatal("failed crash takeover")
	}
	if b.acquireRotationLocked() == nil {
		t.Fatal("stale owner obtained rotation")
	}
	b.session.until = time.Now().Add(time.Second)
	if claim(b) != errStandby || poll.Err() == nil {
		t.Fatal("rejected renewal did not stop device polling")
	}
	a.releaseSessionLocked()
	if claim(b) != nil {
		t.Fatal("failed second handoff")
	}
	b.authState = "starting"
	if b.currentDeviceOwnerLocked(old) || b.authState != "starting" {
		t.Fatal("old callback accepted or disturbed successor")
	}
	b.releaseSessionLocked()
}

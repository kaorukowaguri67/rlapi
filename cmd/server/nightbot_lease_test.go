package main

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestNightbotLeaseLossIsTerminal(t *testing.T) {
	t.Setenv("NIGHTBOT_ADMIN_ORIGIN", "https://staging.example")
	t.Setenv("NIGHTBOT_CREDENTIAL_STORE_KEY", strings.Repeat("k", 32))
	t.Setenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	previous := bridgeClient.Transport
	defer func() { bridgeClient.Transport = previous }()
	for _, status := range []int{409, 503, 204} {
		calls := 0
		var owner string
		bridgeClient.Transport = accessRoundTrip(func(r *http.Request) (*http.Response, error) {
			calls++
			if r.URL.Path != "/internal/nightbot-credentials" || r.Method != "PATCH" {
				t.Fatal("wrong namespace")
			}
			if calls == 1 {
				owner = r.Header.Get("Nightbot-Owner")
				if len(owner) != 64 {
					t.Fatal("missing owner")
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"fence":17}`))}, nil
			}
			if r.Header.Get("Nightbot-Owner") != owner || r.Header.Get("Nightbot-Fence") != "17" || r.Header.Get("Nightbot-Action") != "renew" {
				t.Fatal("wrong fence")
			}
			return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(""))}, nil
		})
		l, err := acquireBotLease()
		if err != nil {
			t.Fatal(err)
		}
		if status == 204 {
			l.mu.Lock()
			l.deadline = time.Now()
			l.mu.Unlock()
		}
		if l.check("renew") || l.ctx.Err() == nil || l.check("renew") || l.finish(true) {
			t.Fatal("lost owner revived")
		}
		if calls > 2 || status == 204 && calls != 1 {
			t.Fatal("stale request")
		}
	}
}

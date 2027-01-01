package rlapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestNightbotDrainWaitsForPeer(t *testing.T) {
	for _, ack := range []bool{false, true} {
		received, allow := make(chan struct{}), make(chan struct{})
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			up := websocket.Upgrader{}
			conn, err := up.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()
			conn.SetCloseHandler(func(code int, text string) error {
				close(received)
				<-allow
				if ack {
					return conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(1000, ""), time.Now().Add(time.Second))
				}
				return nil
			})
			_, _, _ = conn.ReadMessage()
		}))
		rpc, err := NewPsyNet().establishSocket("ws"+strings.TrimPrefix(server.URL, "http"), "player", "token", "session")
		if err != nil {
			t.Fatal(err)
		}
		go rpc.readMessages()
		drained := make(chan bool, 1)
		go func() { drained <- rpc.Drain() }()
		select {
		case <-received:
		case <-time.After(2 * time.Second):
			t.Fatal("peer never saw Close")
		}
		select {
		case <-drained:
			t.Fatal("premature handoff")
		case <-time.After(25 * time.Millisecond):
		}
		close(allow)
		if <-drained != ack || rpc.IsConnected() {
			t.Fatal("incorrect handoff after peer response")
		}
		server.Close()
	}
}

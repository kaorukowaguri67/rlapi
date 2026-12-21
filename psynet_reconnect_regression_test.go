package rlapi

import (
 "net/http"
 "net/http/httptest"
 "strings"
 "sync/atomic"
 "testing"
 "time"

 "github.com/gorilla/websocket"
)

// A duplicate-login disconnect must not poison a fresh PsyNet connection.
// This uses only a local WebSocket fixture; no production credentials are used.
func TestDuplicateLoginAllowsFreshWebSocketSession(t *testing.T) {
 var connections atomic.Int32
 upgrader := websocket.Upgrader{}
 server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
  conn, err := upgrader.Upgrade(w, r, nil)
  if err != nil { return }
  defer conn.Close()
  if connections.Add(1) == 1 {
   _ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "DuplicateLogin"), time.Now().Add(time.Second))
   return
  }
  // Keep the replacement session alive until the test finishes.
  _ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
  for {
   if _, _, err := conn.ReadMessage(); err != nil { return }
  }
 }))
 defer server.Close()
 psy := NewPsyNet()
 url := "ws" + strings.TrimPrefix(server.URL, "http")
 first, err := psy.establishSocket(url, "test-player", "test-token", "first-session")
 if err != nil { t.Fatal(err) }
 first.readMessages()
 if first.IsConnected() || !first.WasDuplicateLogin() {
  t.Fatal("first session must be classified as duplicate login and disconnected")
 }
 _ = first.Close()
 second, err := psy.establishSocket(url, "test-player", "test-token", "replacement-session")
 if err != nil { t.Fatalf("replacement connection failed: %v", err) }
 defer second.Close()
 if !second.IsConnected() || second.WasDuplicateLogin() {
  t.Fatal("duplicate-login state leaked into the replacement session")
 }
 // The WebSocket dial can return before the server handler increments its
 // counter. Wait for the fixture to observe the replacement connection.
 deadline := time.Now().Add(2 * time.Second)
 for connections.Load() < 2 && time.Now().Before(deadline) {
  time.Sleep(time.Millisecond)
 }
 if got := connections.Load(); got != 2 {
  t.Fatalf("expected two distinct websocket connections, got %d", got)
 }
}

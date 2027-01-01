package rlapi

import (
	"context"
	"net/http"
	"time"

	"github.com/gorilla/websocket"
)

// Bind the dedicated client's HTTP exchanges and socket handshake to ownership.
func sessionRequest(r *http.Request, ctx context.Context) *http.Request {
	if ctx == nil {
		return r
	}
	return r.WithContext(ctx)
}
func NewSessionEGS(ctx context.Context) *EGS {
	e := NewEGS()
	e.sessionContext = ctx
	return e
}
func NewSessionPsyNet(ctx context.Context) *PsyNet {
	p := NewPsyNet()
	p.sessionContext = ctx
	return p
}

// Drain reports a normal peer Close frame. Local TCP teardown is insufficient.
// This says nothing about provider-side token revocation.
func (p *PsyNetRPC) Drain() bool {
	defer p.Close()
	if p.peerClosed == nil {
		return false
	}
	select {
	case <-p.peerClosed:
		return true
	default:
	}
	if !p.IsConnected() {
		return false
	}
	deadline := time.Now().Add(3 * time.Second)
	if p.wsConn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), deadline) != nil {
		return false
	}
	select {
	case <-p.peerClosed:
		return true
	case <-time.After(time.Until(deadline)):
		return false
	}
}

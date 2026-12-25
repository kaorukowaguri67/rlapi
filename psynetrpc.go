package rlapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// ErrConnectionClosed is returned by a request that was still waiting
// for its response when the WebSocket connection was closed.
var ErrConnectionClosed = errors.New("websocket connection closed")

// ErrDuplicateLogin signals that another session replaced this connection.
var ErrDuplicateLogin = errors.New("duplicate login")

type emptyRequest struct{}

type EventType int

const (
	EventTypeDisconnected EventType = iota
	EventTypeMessage
)

// Event represents connection events or raw messages from the server
type Event struct {
	Type    EventType
	Content string
}

type pendingResponse struct {
	channel chan *PsyResponse
	stop    func() bool
}

// PsyNetRPC represents an authenticated WebSocket connection.
type PsyNetRPC struct {
	peerClosed chan struct{}
	wsConn *websocket.Conn
	mu     sync.Mutex
	logger *slog.Logger

	pingTimer   *time.Timer
	pongChan    chan struct{}
	eventCh     chan *Event
	pendingReqs map[string]pendingResponse

	requestID     *requestIDCounter
	localPlayerID PlayerID
	connected     bool
	duplicateLogin bool
}

func newPsyNetRPC(wsConn *websocket.Conn, localPlayerID PlayerID, requestID *requestIDCounter, logger *slog.Logger) *PsyNetRPC {
	return &PsyNetRPC{
		peerClosed: make(chan struct{}),
		wsConn:        wsConn,
		localPlayerID: localPlayerID,
		requestID:     requestID,
		pendingReqs:   make(map[string]pendingResponse),
		pongChan:      make(chan struct{}, 1),
		eventCh:       make(chan *Event, 32),
		connected:     true,
		logger:        logger,
	}
}

func (p *PsyNetRPC) IsConnected() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.connected && p.wsConn != nil
}

// WasDuplicateLogin reports an allowlisted upstream disconnect category.
func (p *PsyNetRPC) WasDuplicateLogin() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.duplicateLogin
}

func (p *PsyNetRPC) Close() error {
	p.mu.Lock()
	closed, err := p.closeLocked(true)
	p.mu.Unlock()
	if closed {
		p.sendEvent(EventTypeDisconnected, "")
	}
	return err
}

// closeLocked invalidates the connection before releasing mu, so another
// request cannot reuse a failed writer. Broken transports need no close frame.
func (p *PsyNetRPC) closeLocked(graceful bool) (bool, error) {
	if p.wsConn == nil || !p.connected {
		return false, nil
	}
	p.connected = false
	if graceful {
		_ = p.wsConn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
	}
	err := p.wsConn.Close()
	if p.pingTimer != nil {
		p.pingTimer.Stop()
		p.pingTimer = nil
	}
	for reqID, pending := range p.pendingReqs {
		pending.stop()
		close(pending.channel)
		delete(p.pendingReqs, reqID)
	}
	return true, err
}

func (p *PsyNetRPC) parseMessage(message string) (*PsyResponse, error) {
	delimiter := "\r\n\r\n"
	index := strings.Index(message, delimiter)
	if index == -1 {
		return nil, fmt.Errorf("message does not contain expected delimiter")
	}

	headersPart := message[:index]
	jsonPayload := message[index+len(delimiter):]

	headers := make(map[string]string)
	headerLines := strings.Split(headersPart, "\r\n")
	for _, line := range headerLines {
		if colonIndex := strings.Index(line, ":"); colonIndex != -1 {
			key := strings.TrimSpace(line[:colonIndex])
			value := strings.TrimSpace(line[colonIndex+1:])
			headers[key] = value
		}
	}

	responseID := headers["PsyResponseID"]

	var jsonResult PsyResponse
	if err := json.Unmarshal([]byte(jsonPayload), &jsonResult); err != nil {
		return nil, fmt.Errorf("failed to parse json payload: %w", err)
	}

	jsonResult.ResponseID = responseID

	return &jsonResult, nil
}

func (p *PsyNetRPC) buildMessage(headers map[string]string, body interface{}) (string, error) {
	var message strings.Builder
	var jsonData []byte

	if body != nil {
		var err error
		jsonData, err = json.Marshal(body)
		if err != nil {
			return "", fmt.Errorf("failed to marshal body: %w", err)
		}

		headers["PsySig"] = generatePsySig(jsonData)
	}

	for key, value := range headers {
		message.WriteString(fmt.Sprintf("%s: %s\r\n", key, value))
	}

	message.WriteString("\r\n")
	message.Write(jsonData)

	return message.String(), nil
}

func (p *PsyNetRPC) schedulePing() {
	p.mu.Lock()
	defer p.mu.Unlock()

	if !p.connected || p.wsConn == nil {
		return
	}

	p.pingTimer = time.AfterFunc(pingInterval, p.sendPing)
}

func (p *PsyNetRPC) sendPing() {
	pingMessage, err := p.buildMessage(map[string]string{"PsyPing": ""}, nil)
	if err != nil {
		p.logger.Error("failed to build ping message", slog.String("cause", PsyNetFailureCode(err)))
		return
	}

	p.mu.Lock()
	if !p.connected || p.wsConn == nil {
		p.logger.Error("connection lost while preparing to ping")
		p.mu.Unlock()
		return
	}
	if err := p.writeTextLocked([]byte(pingMessage), time.Now().Add(5*time.Second)); err != nil {
		p.logger.Error("failed to send ping", slog.String("cause", PsyNetFailureCode(err)))
		closed, _ := p.closeLocked(false)
		p.mu.Unlock()
		if closed {
			p.sendEvent(EventTypeDisconnected, "")
		}
		return
	}
	p.mu.Unlock()

	p.logger.Debug("sent ping")

	select {
	case <-p.pongChan:
		p.logger.Debug("received pong")
		p.schedulePing()
	case <-time.After(pongTimeout):
		p.logger.Error("pong timeout reached")
		_ = p.Close()
		return
	}
}

func (p *PsyNetRPC) readMessages() {
	defer func() {
		_ = p.Close()
	}()

	for {
		_, message, err := p.wsConn.ReadMessage()
		if err != nil {
   var remoteClose *websocket.CloseError
   if errors.As(err,&remoteClose) && strings.EqualFold(strings.TrimSpace(remoteClose.Text),"DuplicateLogin"){
    p.mu.Lock()
    p.duplicateLogin=true
    closed,_:=p.closeLocked(false)
    p.mu.Unlock()
    if closed {p.sendEvent(EventTypeDisconnected,"")}
    p.logger.Warn("websocket replaced by another session")
    return
   }
			if websocket.IsCloseError(err, websocket.CloseNormalClosure) && p.peerClosed != nil { close(p.peerClosed) }
			if errors.Is(err, net.ErrClosed) {
				p.logger.Debug("websocket closed", slog.String("cause", PsyNetFailureCode(err)))
			} else {
				p.logger.Error("failed to read websocket message", slog.String("cause", PsyNetFailureCode(err)))
			}
			break
		}

		if strings.HasPrefix(string(message), "PsyPong:") {
			select {
			case p.pongChan <- struct{}{}:
			default:
			}
			continue
		}

		p.logger.Debug("received websocket response")

		response, err := p.parseMessage(string(message))
		if err != nil {
			p.logger.Error("failed to parse psynet message", slog.String("cause", PsyNetFailureCode(err)))
			p.sendEvent(EventTypeMessage, string(message))
			continue
		}

		if response.ResponseID != "" {
			p.mu.Lock()
			pending, exists := p.pendingReqs[response.ResponseID]
			if exists {
				delete(p.pendingReqs, response.ResponseID)
			}
			p.mu.Unlock()

			if exists {
				pending.stop()
				pending.channel <- response
				close(pending.channel)
				continue
			}
		}

		p.sendEvent(EventTypeMessage, string(message))
	}
}

// writeTextLocked requires mu; a failed write makes a Gorilla connection unusable.
func (p *PsyNetRPC) writeTextLocked(message []byte, deadline time.Time) error {
	if err := p.wsConn.SetWriteDeadline(deadline); err != nil {
		return err
	}
	return p.wsConn.WriteMessage(websocket.TextMessage, message)
}

func (p *PsyNetRPC) sendRequestAsync(ctx context.Context, service string, data interface{}) (<-chan *PsyResponse, error) {
	if !p.IsConnected() {
		return nil, fmt.Errorf("websocket connection not established")
	}

	requestID := p.requestID.getID()
	p.logger.Debug("sending websocket request", slog.String("requestID", requestID))

	respCh := make(chan *PsyResponse, 1)

	headers := map[string]string{
		"PsyService":   service,
		"PsyRequestID": requestID,
	}
	message, err := p.buildMessage(headers, data)
	if err != nil {
		return nil, fmt.Errorf("failed to buildm message: %w", err)
	}

	p.mu.Lock()
	if !p.connected || p.wsConn == nil {
		p.mu.Unlock()
		return nil, fmt.Errorf("connection lost while preparing to send")
	}

	if err := ctx.Err(); err != nil {
		p.mu.Unlock()
		return nil, err
	}
	deadline := time.Now().Add(5 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	if err := p.writeTextLocked([]byte(message), deadline); err != nil {
		closed, _ := p.closeLocked(false)
		p.mu.Unlock()
		if closed {
			p.sendEvent(EventTypeDisconnected, "")
		}
		return nil, fmt.Errorf("failed to send request: %w", err)
	}

	// The receiver also takes mu, so even an immediate reply cannot beat registration.
	stop := context.AfterFunc(ctx, func() {
		p.mu.Lock()
		pending, exists := p.pendingReqs[requestID]
		if exists {
			delete(p.pendingReqs, requestID)
			close(pending.channel)
		}
		p.mu.Unlock()
	})
	p.pendingReqs[requestID] = pendingResponse{channel: respCh, stop: stop}
	p.mu.Unlock()

	return respCh, nil
}

func (p *PsyNetRPC) awaitResponse(ctx context.Context, respCh <-chan *PsyResponse, result interface{}) error {
	select {
	case response, ok := <-respCh:
		if !ok || response == nil {
			// The channel was closed without a response: either Close()
			// ran while this request was pending, or the request's
			// context ended and the cancellation callback got here first.
			if err := ctx.Err(); err != nil {
				return err
			}
			return ErrConnectionClosed
		}

		if response.Error != nil {
			return response.Error
		}

		if err := json.Unmarshal(response.Result, result); err != nil {
			return fmt.Errorf("failed to unmarshal response: %w", err)
		}

		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (p *PsyNetRPC) sendRequestSync(ctx context.Context, service string, data interface{}, result interface{}) error {
	respCh, err := p.sendRequestAsync(ctx, service, data)
	if err != nil {
		return fmt.Errorf("failed to send async request for service: %s, err: %w", service, err)
	}

	return p.awaitResponse(ctx, respCh, result)
}

// Events returns a channel that receives raw messages and connection events
func (p *PsyNetRPC) Events() <-chan *Event {
	return p.eventCh
}

func (p *PsyNetRPC) sendEvent(eventType EventType, content string) {
	select {
	case p.eventCh <- &Event{
		Type:    eventType,
		Content: content,
	}:
	default:
		p.logger.Warn("event channel is full, dropping event",
			slog.String("type", fmt.Sprintf("%d", eventType)))
	}
}

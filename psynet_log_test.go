package rlapi

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
)

func TestTransportLogsOmitUpstreamData(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	client := NewPsyNetWithLogger(logger)
	// Unsupported scheme and invalid control character prevent network access.
	const marker = "sensitive-fixture"
	_, _ = client.establishSocket("invalid://fixture.invalid/?sig="+marker, "", marker, marker)
	_ = client.postJSON([]string{"bad\n" + marker}, nil, nil)
	rpc := newPsyNetRPC(nil, "", nil, logger)
	for i := 0; i <= cap(rpc.eventCh); i++ {
		rpc.sendEvent(EventTypeDisconnected, marker)
	}
	if !strings.Contains(logs.String(), "dropping event") || strings.Contains(logs.String(), marker) {
		t.Fatal("expected diagnostics without URL or event data")
	}
}

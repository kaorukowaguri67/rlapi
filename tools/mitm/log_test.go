package main

import (
	"bytes"
	"log"
	"strings"
	"testing"
)

func TestLogsExcludeFrameData(t *testing.T) {
	var output bytes.Buffer
	old := log.Writer()
	log.SetOutput(&output)
	defer log.SetOutput(old)
	for _, response := range []bool{true, false} {
		logWS(response, []byte("synthetic-private-frame"))
	}
	if strings.Contains(output.String(), "synthetic") || strings.Count(output.String(), "bytes=") != 2 {
		t.Fatal("frame diagnostics must contain only metadata")
	}
}

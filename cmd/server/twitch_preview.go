package main

import (
 "encoding/json"
 "net/http"
 "sync"
 "time"
)

var twitchLivePreview struct {
 sync.Mutex
 until time.Time
}

func twitchLivePreviewActive(now time.Time) bool {
 twitchLivePreview.Lock()
 defer twitchLivePreview.Unlock()
 return now.Before(twitchLivePreview.until)
}

// Global presentation test, deliberately separate from genuine Twitch status.
// It is owner-controlled, same-origin, and automatically expires.
func twitchLivePreviewHandler(w http.ResponseWriter, r *http.Request) {
 if r.Method == http.MethodPost {
  if !debugSameOrigin(r) {
   writeJSON(w, http.StatusForbidden, map[string]string{"error": "Same-origin HTTPS required"})
   return
  }
  r.Body = http.MaxBytesReader(w, r.Body, 1024)
  var input struct { Enabled *bool }
  if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.Enabled == nil {
   writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Expected enabled boolean"})
   return
  }
  twitchLivePreview.Lock()
  if *input.Enabled {
   twitchLivePreview.until = time.Now().Add(5 * time.Minute)
  } else {
   twitchLivePreview.until = time.Time{}
  }
  twitchLivePreview.Unlock()
 }
 twitchLivePreview.Lock()
 until := twitchLivePreview.until
 twitchLivePreview.Unlock()
 writeJSON(w, http.StatusOK, map[string]any{"enabled": time.Now().Before(until), "expiresAt": until})
}

package rlapi

import (
 "net/http"
 "io"
 "strings"
 "net/http/httptest"
 "testing"
)

// A PsyNet redirect must not carry credentials to another endpoint.
func TestPsyNetHTTPClientDoesNotFollowRedirect(t *testing.T) {
 var forwarded bool
 destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
  forwarded = true
  w.WriteHeader(http.StatusOK)
 }))
 defer destination.Close()
 source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
  http.Redirect(w, r, destination.URL, http.StatusTemporaryRedirect)
 }))
 defer source.Close()

 client := NewPsyNet().client
 req, err := http.NewRequest(http.MethodPost, source.URL, nil)
 if err != nil { t.Fatal(err) }
 req.Header.Set("PsyBuildSecret", "synthetic-test-secret")
 resp, err := client.Do(req)
 if err != nil { t.Fatal(err) }
 defer resp.Body.Close()
 if resp.StatusCode != http.StatusTemporaryRedirect {
  t.Fatalf("redirect status = %d; want 307", resp.StatusCode)
 }
 if forwarded { t.Fatal("PsyNet client followed redirect") }
}

func TestPsyNetHTTPClientTimeoutConfigured(t *testing.T) {
 client := NewPsyNet().client
 if client.Timeout <= 0 || client.Timeout > httpTimeout {
  t.Fatalf("unexpected timeout: %v", client.Timeout)
 }
 if maxPsyResponseBytes != 2<<20 { t.Fatal("response cap unexpectedly changed") }
}

type psyNetRoundTripFunc func(*http.Request) (*http.Response, error)
func (f psyNetRoundTripFunc) RoundTrip(r *http.Request) (*http.Response,error) {return f(r)}

// The body cap must reject oversized responses even when the upstream
// reports HTTP 200. Synthetic transport keeps all credentials offline.
func TestPsyNetRejectsOversizedHTTPResponse(t *testing.T) {
 p:=NewPsyNet()
 p.client.Transport=psyNetRoundTripFunc(func(r *http.Request)(*http.Response,error){
  return &http.Response{StatusCode:http.StatusOK,Body:io.NopCloser(strings.NewReader(strings.Repeat("x",maxPsyResponseBytes+1))),Header:make(http.Header)},nil
 })
 var result map[string]interface{}
 err:=p.postJSON([]string{"Auth","AuthPlayer","v2"},map[string]string{"test":"synthetic"},&result)
 if err==nil || !strings.Contains(err.Error(),"exceeds size limit"){t.Fatalf("expected bounded-response error, got %v",err)}
}

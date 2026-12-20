package main

import (
 "io"
 "net/http"
 "net/http/httptest"
 "strings"
 "sync/atomic"
 "testing"
)

func TestPeakBridgeRejectsOversizedResponse(t *testing.T) {
 server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  if r.Header.Get("Authorization")!="Bearer synthetic" {t.Error("missing authorization")}
  _,_=io.WriteString(w,strings.Repeat("x",131073))
 }))
 defer server.Close()
 t.Setenv("AUTH_BRIDGE_URL",server.URL+"/internal/auth")
 t.Setenv("AUTH_BRIDGE_SECRET","synthetic")
 _,err:=peakBridge(http.MethodGet,"player",nil)
 if err==nil||!strings.Contains(err.Error(),"invalid peak bridge response"){
  t.Fatalf("expected bounded response error, got %v",err)
 }
}

func TestPeakBridgeDoesNotLeakUpstreamErrorBody(t *testing.T) {
 const marker="synthetic-private-upstream-body"
 server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  w.WriteHeader(http.StatusBadGateway)
  _,_=io.WriteString(w,marker)
 }))
 defer server.Close()
 t.Setenv("AUTH_BRIDGE_URL",server.URL+"/internal/auth")
 t.Setenv("AUTH_BRIDGE_SECRET","synthetic")
 _,err:=peakBridge(http.MethodGet,"player",nil)
 if err==nil||!strings.Contains(err.Error(),"HTTP 502")||strings.Contains(err.Error(),marker){
  t.Fatalf("expected status-only error, got %v",err)
 }
}

func TestPeakBridgeRefusesRedirect(t *testing.T) {
 var reached atomic.Bool
 target:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){reached.Store(true)}))
 defer target.Close()
 source:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  http.Redirect(w,r,target.URL,http.StatusTemporaryRedirect)
 }))
 defer source.Close()
 t.Setenv("AUTH_BRIDGE_URL",source.URL+"/internal/auth")
 t.Setenv("AUTH_BRIDGE_SECRET","synthetic")
 _,err:=peakBridge(http.MethodGet,"player",nil)
 if err==nil||reached.Load() {t.Fatalf("bridge followed redirect or accepted redirect: %v",err)}
}

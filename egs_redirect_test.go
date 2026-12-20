package rlapi

import (
 "io"
 "net/http"
 "net/http/httptest"
 "strings"
 "sync/atomic"
 "testing"
)

func TestEpicClientRejectsRedirectWithoutForwardingCredentials(t *testing.T) {
 var received atomic.Bool
 destination:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  received.Store(true)
  w.WriteHeader(http.StatusOK)
 }))
 defer destination.Close()
 source:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  if r.Header.Get("Authorization")!="Bearer synthetic-secret" {
   t.Errorf("initial request missing authorization")
  }
  http.Redirect(w,r,destination.URL,http.StatusTemporaryRedirect)
 }))
 defer source.Close()
 req,err:=http.NewRequest(http.MethodPost,source.URL,strings.NewReader("grant_type=refresh_token"))
 if err!=nil {t.Fatal(err)}
 req.Header.Set("Authorization","Bearer synthetic-secret")
 resp,err:=NewEGS().client.Do(req)
 if err!=nil {t.Fatal(err)}
 defer resp.Body.Close()
 _,_=io.Copy(io.Discard,resp.Body)
 if resp.StatusCode!=http.StatusTemporaryRedirect {t.Fatalf("redirect status=%d, want 307",resp.StatusCode)}
 if received.Load() {t.Fatal("OAuth client followed redirect to an untrusted destination")}
}

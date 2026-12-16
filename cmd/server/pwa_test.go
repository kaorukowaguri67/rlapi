package main

import (
 "encoding/json"
 "image/png"
 "net/http"
 "net/http/httptest"
 "strings"
 "testing"
)

func TestPWARoutes(t *testing.T) {
 mux:=http.NewServeMux()
 registerPWA(mux,"revision A")
 get:=func(path string)*httptest.ResponseRecorder{
  t.Helper()
  w:=httptest.NewRecorder()
  mux.ServeHTTP(w,httptest.NewRequest(http.MethodGet,path,nil))
  if w.Code!=http.StatusOK{t.Fatalf("%s: HTTP %d",path,w.Code)}
  return w
 }
 manifest:=get("/manifest.webmanifest")
 if !strings.HasPrefix(manifest.Header().Get("Content-Type"),"application/manifest+json"){t.Fatal("wrong manifest MIME")}
 var m struct{Display string;Scope string;StartURL string `json:"start_url"`}
 if err:=json.Unmarshal(manifest.Body.Bytes(),&m);err!=nil||m.Display!="standalone"||m.Scope!="/"||m.StartURL!="/"{t.Fatalf("invalid manifest: %+v: %v",m,err)}
 worker:=get("/sw.js")
 if worker.Header().Get("Cache-Control")!="no-cache"||strings.Contains(worker.Body.String(),"__RL_PWA_VERSION__"){t.Fatal("unversioned or stale worker")}
 mux2:=http.NewServeMux();registerPWA(mux2,"revision B")
 w2:=httptest.NewRecorder();mux2.ServeHTTP(w2,httptest.NewRequest(http.MethodGet,"/sw.js",nil))
 if worker.Body.String()==w2.Body.String(){t.Fatal("frontend revision must change worker")}
 offline:=get("/pwa-offline")
 if !strings.Contains(offline.Body.String(),"Not live"){t.Fatal("missing offline warning")}
 for _,entry:=range []struct{path string;size int}{{"/pwa-icon-180.png",180},{"/pwa-icon-192.png",192},{"/pwa-icon-512.png",512}}{
  r:=get(entry.path)
  cfg,err:=png.DecodeConfig(r.Body)
  if err!=nil||cfg.Width!=entry.size||cfg.Height!=entry.size{t.Fatalf("%s: %v %v",entry.path,cfg,err)}
 }
}

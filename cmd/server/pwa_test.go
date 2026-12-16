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

func TestPWAThemeVariants(t *testing.T){
 mux:=http.NewServeMux()
 registerPWA(mux,"theme-test")
 get:=func(path string)*httptest.ResponseRecorder{
  t.Helper();w:=httptest.NewRecorder();mux.ServeHTTP(w,httptest.NewRequest(http.MethodGet,path,nil));if w.Code!=http.StatusOK{t.Fatalf("%s: HTTP %d",path,w.Code)};return w
 }
 const head=`<link id="pwaManifest" rel="manifest" href="/manifest.webmanifest"><link id="pwaTouchIcon" rel="apple-touch-icon" href="/pwa-icon-180.png">`
 for _,theme:=range pwaThemes{
  var m struct{
   ID string `json:"id"`
   StartURL string `json:"start_url"`
   ThemeColor string `json:"theme_color"`
   Icons []struct{Src string;Sizes string}
  }
  response:=get("/manifest.webmanifest?icon="+theme)
  if err:=json.Unmarshal(response.Body.Bytes(),&m);err!=nil{t.Fatal(err)}
  if m.ID!="/"||m.StartURL!="/?icon="+theme||m.ThemeColor!=pwaThemeColors[theme]{t.Fatalf("wrong identity for %s: %+v",theme,m)}
  if len(m.Icons)!=2||m.Icons[0].Src!="/pwa-icons/"+theme+"-192.png"||m.Icons[1].Src!="/pwa-icons/"+theme+"-512.png"{t.Fatalf("wrong icons for %s: %+v",theme,m.Icons)}
  page:=pwaPageHead(head,theme)
  if !strings.Contains(page,`href="/manifest.webmanifest?icon=`+theme+`"`)||!strings.Contains(page,`href="/pwa-icons/`+theme+`-180.png"`){t.Fatalf("wrong install metadata: %s",page)}
  for _,entry:=range []struct{suffix string;size int}{{"-180.png",180},{"-192.png",192},{"-512.png",512}}{
   path:="/pwa-icons/"+theme+entry.suffix
   response:=get(path)
   cfg,err:=png.DecodeConfig(response.Body)
   if err!=nil||cfg.Width!=entry.size||cfg.Height!=entry.size{t.Fatalf("%s: wrong size: %+v %v",path,cfg,err)}
  }
 }
 if pwaTheme("../evil")!="bw"||strings.Contains(pwaPageHead(head,`"><script>`),"<script>"){t.Fatal("unvalidated icon name")}
}

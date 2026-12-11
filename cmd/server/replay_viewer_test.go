package main

import (
    "bytes"
    "compress/gzip"
    "context"
    "crypto/sha256"
    "time"
    "fmt"
    "net/http"
    "net/http/httptest"
    "net/url"
    "strings"
    "testing"
)

func TestReplayViewerAuth(t *testing.T){
    mux:=http.NewServeMux();registerReplayViewer(mux)
    for _,part:=range []string{"status","trajectory"}{
        res:=httptest.NewRecorder()
        mux.ServeHTTP(res,httptest.NewRequest("GET","/beta/replay-api/"+strings.Repeat("a",64)+"/"+part,nil))
        if res.Code!=401 || !strings.Contains(res.Header().Get("Cache-Control"),"no-store"){t.Fatal("private endpoint exposed")}
    }
}

func TestReplayTrajectoryChecksIntegrity(t *testing.T){
    owner,hash,token:=strings.Repeat("a",32),strings.Repeat("b",64),strings.Repeat("c",64)
    var buf bytes.Buffer
    gz:=gzip.NewWriter(&buf);_,_=gz.Write([]byte("{}"));_=gz.Close()
    packed:=buf.Bytes();digest:=fmt.Sprintf("%x",sha256.Sum256(packed))
    for _,bad:=range []bool{false,true}{
        s:=httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
            if r.URL.Path!="/v1/analysis/"+owner+"/"+hash+"/trajectory"||r.Header.Get("Authorization")!="Bearer "+token||r.Header.Get("Accept-Encoding")!="identity"{t.Error("scope or headers")}
            w.Header().Set("Content-Type","application/gzip")
            if bad {w.Header().Set("X-Trajectory-SHA256",strings.Repeat("0",64))}else{w.Header().Set("X-Trajectory-SHA256",digest)}
            _,_=w.Write(packed)
        }))
        u,_:=url.Parse(s.URL)
        data,got,code,err:=fetchReplayTrajectory(context.Background(),s.Client(),replayConfig{u,owner,token},hash)
        s.Close()
        if bad {if err==nil||code!=502{t.Fatal("bad digest accepted")}}else if err!=nil||code!=200||got!=digest||!bytes.Equal(data,packed){t.Fatal("valid trajectory rejected",err)}
    }
}

func TestReplayRecordedRoutes(t *testing.T){
    t.Setenv("DEBUG_USERNAME","fixture-user");t.Setenv("DEBUG_PASSWORD","fixture-password")
    mux:=http.NewServeMux();if err:=registerBeta(mux);err!=nil{t.Fatal(err)}
    token:="recorded-fixture-session";key:=sha256.Sum256([]byte(token))
    debugSessions.Lock();debugSessions.tokens[key]=time.Now().Add(time.Hour);debugSessions.Unlock()
    t.Cleanup(func(){debugSessions.Lock();delete(debugSessions.tokens,key);debugSessions.Unlock()})
    hash:=strings.Repeat("a",64)
    for _,entry:=range []struct{path string; anonymous int; marker string}{
        {"/beta/recorded/"+hash,303,"Recorded replay"},
        {"/beta/replay-assets/model.mjs",401,"export function validate"},
        {"/beta/replay-assets/viewer.mjs",401,"loadTrajectory"},
        {"/beta/replay-assets/arena3d.mjs",401,"createArena"},
    }{
        for _,authorized:=range []bool{false,true}{
            r:=httptest.NewRequest("GET",entry.path,nil)
            if authorized{r.AddCookie(&http.Cookie{Name:"__Host-rl_debug",Value:token})}
            w:=httptest.NewRecorder();mux.ServeHTTP(w,r)
            if authorized {if w.Code!=200||!strings.Contains(w.Body.String(),entry.marker){t.Fatalf("route %s unavailable: %d",entry.path,w.Code)}}else if w.Code!=entry.anonymous{t.Fatalf("route %s anonymous status %d",entry.path,w.Code)}
            if !strings.Contains(w.Header().Get("Cache-Control"),"no-store"){t.Fatal("private response cacheable")}
        }
    }
}

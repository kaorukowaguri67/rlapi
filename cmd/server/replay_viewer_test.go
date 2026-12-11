package main

import (
    "bytes"
    "compress/gzip"
    "context"
    "crypto/sha256"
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

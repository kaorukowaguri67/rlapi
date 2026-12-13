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
    for _,part:=range []string{"status","trajectory","player-mapping","statistics","recorded-scoreboard"}{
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

func TestReplayMappingProxy(t *testing.T){
    owner,hash,token:=strings.Repeat("a",32),strings.Repeat("b",64),strings.Repeat("c",64)
    valid:=fmt.Sprintf(`{"schema_version":2,"kind":"player_mapping","sha256":"%s","stats_sha256":"%s","trajectory_sha256":"%s","trajectory_to_stats_slots":[2,1]}`,hash,strings.Repeat("d",64),strings.Repeat("e",64))
    for _,tc:=range []struct{name,body string; upstream,want int}{
        {"valid",valid,200,200},
        {"duplicate",strings.Replace(valid,"[2,1]","[2,2]",1),200,502},
        {"zero",strings.Replace(valid,"[2,1]","[0,1]",1),200,502},
        {"wrong hash",strings.Replace(valid,hash,strings.Repeat("f",64),1),200,502},
        {"trailing",valid+" {}",200,502},
        {"oversized",valid+strings.Repeat(" ",1024),200,502},
        {"unknown field",strings.TrimSuffix(valid,"}")+`,"private_identities":[]}`,200,502},
        {"missing","{}",404,404},
        {"stale","{}",409,404},
    }{t.Run(tc.name,func(t *testing.T){
        s:=httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
            if r.URL.Path!="/v1/analysis/"+owner+"/"+hash+"/player-mapping"||r.Header.Get("Authorization")!="Bearer "+token{t.Error("scope or auth")}
            w.WriteHeader(tc.upstream);_,_=w.Write([]byte(tc.body))
        }));defer s.Close()
        u,_:=url.Parse(s.URL)
        m,code,err:=fetchReplayMapping(context.Background(),s.Client(),replayConfig{u,owner,token},hash)
        if code!=tc.want||(err==nil)!=(tc.want==200){t.Fatalf("code %d err %v",code,err)}
        if tc.want==200&&(len(m.Slots)!=2||m.Slots[0]!=2){t.Fatal("incorrect mapping")}
    })}
}
func TestReplayStatisticsExactBytes(t *testing.T){
    owner,hash,token:=strings.Repeat("a",32),strings.Repeat("b",64),strings.Repeat("c",64)
    raw:=fmt.Sprintf(`{ "schema_version":1, "sha256":"%s","analyzer":"subtr-actor-1.0.0","players":[{"slot":1,"metrics":{"core":{"score":10}}}]} `,hash)
    s:=httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        if r.URL.Path!="/v1/analysis/"+owner+"/"+hash||r.Header.Get("Authorization")!="Bearer "+token{t.Error("scope or auth")}
        _,_=w.Write([]byte(raw))
    }));defer s.Close()
    u,_:=url.Parse(s.URL)
    data,code,err:=fetchReplayStatistics(context.Background(),s.Client(),replayConfig{u,owner,token},hash)
    if err!=nil||code!=200||string(data)!=raw{t.Fatal("statistics bytes changed",code,err)}
}

func TestRecordedScoreboardProxy(t *testing.T){
    owner,hash,token:=strings.Repeat("a",32),strings.Repeat("b",64),strings.Repeat("c",64)
    valid:=fmt.Sprintf(`{"schema_version":1,"kind":"recorded_scoreboard","source":"replay_header","sha256":"%s","players":[{"row":1,"team":0,"score":545,"goals":2,"assists":1,"saves":null,"shots":5}],"blue_score":2,"orange_score":1}`,hash)
    for _,tc:=range []struct{name,body string;upstream,want int}{
        {"valid",valid,200,200},
        {"private",strings.Replace(valid,`"row":1`,`"row":1,"name":"private"`,1),200,502},
        {"wrong row",strings.Replace(valid,`"row":1`,`"row":2`,1),200,502},
        {"wrong digest",strings.Replace(valid,hash,strings.Repeat("e",64),1),200,502},
        {"negative",strings.Replace(valid,"545","-1",1),200,502},
        {"missing","{}",404,404},
    }{t.Run(tc.name,func(t *testing.T){
        s:=httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
            if r.URL.Path!="/v1/analysis/"+owner+"/"+hash+"/recorded-scoreboard"||r.Header.Get("Authorization")!="Bearer "+token{t.Error("scope or auth")}
            w.WriteHeader(tc.upstream);_,_=w.Write([]byte(tc.body))
        }));defer s.Close()
        u,_:=url.Parse(s.URL)
        _,code,err:=fetchRecordedScoreboard(context.Background(),s.Client(),replayConfig{u,owner,token},hash)
        if code!=tc.want||(err==nil)!=(tc.want==200){t.Fatalf("code %d err %v",code,err)}
    })}
}

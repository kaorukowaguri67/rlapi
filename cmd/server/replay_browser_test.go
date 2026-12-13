package main

import (
    "bytes"
    "compress/gzip"
    "crypto/sha256"
    "encoding/json"
    "fmt"
    "net/http"
    "net/http/httptest"
    "net/url"
    "os"
    "os/exec"
    "path/filepath"
    "strings"
    "testing"
    "time"
)

type browserFixtureTransport struct { target *url.URL; transport http.RoundTripper }
func (b browserFixtureTransport) RoundTrip(r *http.Request)(*http.Response,error){
    if r.URL.Scheme!="https" || r.URL.Host!="rl-replay-engine-render-test.onrender.com"{return nil,fmt.Errorf("unexpected origin")}
    q:=r.Clone(r.Context());u:=*r.URL;u.Scheme=b.target.Scheme;u.Host=b.target.Host;q.URL=&u;q.Host=b.target.Host
    return b.transport.RoundTrip(q)
}

// This is a controlled browser fixture, not a live cloud benchmark. Exercise
// the actual website handlers, authorization, proxy and renderer over HTTPS.
func TestReplayBrowser(t *testing.T){
    if os.Getenv("REPLAY_BROWSER_TEST")!="1"{t.Skip("browser verification is opt-in")}
    t.Setenv("DEBUG_USERNAME","fixture-owner");t.Setenv("DEBUG_PASSWORD","fixture-password")
    t.Setenv("REPLAY_ENGINE_URL","https://rl-replay-engine-render-test.onrender.com")
    t.Setenv("REPLAY_OWNER_ID","legacy");secret:=strings.Repeat("c",64);t.Setenv("REPLAY_READ_TOKEN",secret)
    hash:=strings.Repeat("a",64);badHash:=strings.Repeat("b",64);pendingHash:=strings.Repeat("d",64)
    frames:=make([]any,301)
    for i:=range frames {
        n:=float64(i)/10
        frames[i]=[]any{n,300-n,[]float64{n*50,n*20,100+n*10},[]any{
            []any{n*40,n*10,20,128,0,0,0,0,1},
            []any{-n*30,-n*20,20,255,1,0,0,1,0},
        }}
    }
    makePacked:=func(h string)[]byte{
        var buf bytes.Buffer;gz:=gzip.NewWriter(&buf)
        if err:=json.NewEncoder(gz).Encode(map[string]any{"schema_version":1,"kind":"trajectory","sha256":h,"boost_scale":255,"player_count":2,"frames":frames,
            "goals":[]any{map[string]any{"time":12,"team":0,"blue_score":1,"orange_score":0}}});err!=nil{t.Fatal(err)}
        if err:=gz.Close();err!=nil{t.Fatal(err)};return buf.Bytes()
    }
    packed,badPacked:=makePacked(hash),makePacked(badHash)
    realHash:="709c0cde2286a1ae0df40de7d58e650371e103f2b4dbf9c8316ac3d53913fc6e"
    raw,err:=os.ReadFile("../../tests/fixtures/public-rlcs-trajectory.json");if err!=nil{t.Fatal(err)}
    var realBuffer bytes.Buffer;realZip:=gzip.NewWriter(&realBuffer);if _,err=realZip.Write(raw);err!=nil{t.Fatal(err)};if err=realZip.Close();err!=nil{t.Fatal(err)}
    realPacked:=realBuffer.Bytes()
    summary:=[]byte(fmt.Sprintf(`{"schema_version":1,"sha256":"%s","analyzer":"subtr-actor-1.0.0","players":[{"slot":1,"metrics":{"core":{"score":123}}},{"slot":2,"metrics":{"core":{"score":456}}}]}`,hash))
    upstream:=httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        if r.Header.Get("Authorization")!="Bearer "+secret{t.Error("missing private upstream credential");w.WriteHeader(401);return}
        switch r.URL.Path {
        case "/v1/analysis/legacy/"+hash+"/status","/v1/analysis/legacy/"+badHash+"/status","/v1/analysis/legacy/"+pendingHash+"/status","/v1/analysis/legacy/"+realHash+"/status":
            h:=strings.Split(r.URL.Path,"/")[4];state:="done";if h==pendingHash{state="queued"}
            w.Header().Set("Content-Type","application/json");_ = json.NewEncoder(w).Encode(map[string]any{"schema_version":1,"sha256":h,"analysis":map[string]any{"stats":map[string]any{"state":"done","attempts":1},"trajectory":map[string]any{"state":state,"attempts":1}}})
        case "/v1/analysis/legacy/"+hash+"/trajectory","/v1/analysis/legacy/"+badHash+"/trajectory","/v1/analysis/legacy/"+realHash+"/trajectory":
            body:=packed;sum:=fmt.Sprintf("%x",sha256.Sum256(packed))
            if strings.Contains(r.URL.Path,realHash){body=realPacked;sum=fmt.Sprintf("%x",sha256.Sum256(body))}
            if strings.Contains(r.URL.Path,badHash){body=badPacked;sum=strings.Repeat("0",64)}
            w.Header().Set("Content-Type","application/gzip");w.Header().Set("X-Trajectory-SHA256",sum);_,_=w.Write(body)
        case "/v1/analysis/legacy/"+hash+"/player-mapping":
            w.Header().Set("Content-Type","application/json")
            _=json.NewEncoder(w).Encode(map[string]any{"schema_version":2,"kind":"player_mapping","sha256":hash,"stats_sha256":fmt.Sprintf("%x",sha256.Sum256(summary)),"trajectory_sha256":fmt.Sprintf("%x",sha256.Sum256(packed)),"trajectory_to_stats_slots":[]int{2,1}})
        case "/v1/analysis/legacy/"+hash:
            w.Header().Set("Content-Type","application/json");_,_=w.Write(summary)
        case "/v1/analysis/legacy/"+hash+"/recorded-scoreboard","/v1/analysis/legacy/"+pendingHash+"/recorded-scoreboard":
            h:=strings.Split(r.URL.Path,"/")[4]
            w.Header().Set("Content-Type","application/json")
            _=json.NewEncoder(w).Encode(map[string]any{"schema_version":1,"kind":"recorded_scoreboard","source":"replay_header","sha256":h,"players":[]any{map[string]any{"row":1,"team":0,"score":545,"goals":2,"assists":1,"saves":nil,"shots":5}},"blue_score":2,"orange_score":1})
        case "/v1/analysis/legacy/"+badHash+"/recorded-scoreboard","/v1/analysis/legacy/"+realHash+"/recorded-scoreboard":
            w.WriteHeader(404)
        case "/v1/analysis/legacy/"+realHash+"/player-mapping":
            w.WriteHeader(404)
        default: t.Errorf("unexpected upstream path: %s",r.URL.Path);w.WriteHeader(404)
        }
    }));defer upstream.Close()
    u,_:=url.Parse(upstream.URL);old:=replayHTTP;defer func(){replayHTTP=old}()
    replayHTTP=&http.Client{Transport:browserFixtureTransport{u,upstream.Client().Transport},Timeout:15*time.Second,CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}}
    mux:=http.NewServeMux();if err:=registerBeta(mux);err!=nil{t.Fatal(err)}
    mux.HandleFunc("POST /debug/login",debugLogin)
    site:=httptest.NewTLSServer(mux);defer site.Close()
    script,err:=filepath.Abs("../../tests/replay-browser.mjs");if err!=nil{t.Fatal(err)}
    cmd:=exec.Command("node",script);cmd.Env=append(os.Environ(),"REPLAY_BROWSER_ORIGIN="+site.URL);out,err:=cmd.CombinedOutput()
    if err!=nil{t.Fatalf("browser verification failed: %v\n%s",err,out)}
    t.Logf("%s",out)
}

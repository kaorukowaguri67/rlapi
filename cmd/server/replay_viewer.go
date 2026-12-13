package main

import (
    "context"
    "crypto/sha256"
    "encoding/hex"
    "encoding/json"
    "errors"
    "io"
    "net/http"
    "net/url"
    "strings"
)

const replayTrajectoryLimit = 8 * 1024 * 1024

func registerReplayViewer(mux *http.ServeMux) {
    mux.HandleFunc("GET /beta/matches", replayView)
    mux.HandleFunc("GET /beta/matches/{hash}", replayView)
    mux.HandleFunc("GET /beta/replay-api/{hash}/{part}", replayViewerAPI)
}

func replayViewerAPI(w http.ResponseWriter, r *http.Request) {
    w.Header().Set("Cache-Control", "private, no-store")
    w.Header().Set("X-Content-Type-Options", "nosniff")
    w.Header().Set("Referrer-Policy", "no-referrer")
    if !debugAuthorized(r) { http.Error(w,"Unauthorized",401); return }
    hash, part := r.PathValue("hash"),r.PathValue("part")
    if !replayHashPattern.MatchString(hash) || (part!="status" && part!="trajectory" && part!="player-mapping" && part!="statistics" && part!="recorded-scoreboard") || r.URL.RawQuery!="" {
        http.Error(w,"Invalid replay request",400); return
    }
    c,err:=configuredReplay()
    if err!=nil {http.Error(w,"Replay service not configured",503);return}
    select {case replayReadGate<-struct{}{}:defer func(){<-replayReadGate}(); default:http.Error(w,"Replay service busy",429);return}
    if part=="recorded-scoreboard" {
        data,code,err:=fetchRecordedScoreboard(r.Context(),replayHTTP,c,hash)
        if err!=nil {http.Error(w,"Recorded scoreboard unavailable",code);return}
        w.Header().Set("Content-Type","application/json")
        _,_=w.Write(data)
        return
    }
    if part=="statistics" {
        data,code,err:=fetchReplayStatistics(r.Context(),replayHTTP,c,hash)
        if err!=nil {http.Error(w,"Replay statistics unavailable",code);return}
        w.Header().Set("Content-Type","application/json")
        _,_=w.Write(data)
        return
    }
    if part=="player-mapping" {
        value,code,err:=fetchReplayMapping(r.Context(),replayHTTP,c,hash)
        if err!=nil {http.Error(w,"Replay mapping unavailable",code);return}
        w.Header().Set("Content-Type","application/json")
        _=json.NewEncoder(w).Encode(value)
        return
    }
    if part=="status" {
        var value struct {
            Schema int `json:"schema_version"`
            Hash string `json:"sha256"`
            Analysis map[string]struct {
                State string `json:"state"`
                Attempts int `json:"attempts"`
            } `json:"analysis"`
        }
        err:=replayFetch(r.Context(),replayHTTP,c,"/v1/analysis/"+c.owner+"/"+hash+"/status",url.Values{},&value)
        if err!=nil || value.Hash!=hash || value.Schema!=1 || len(value.Analysis)!=2 {http.Error(w,"Replay status unavailable",503);return}
        for _,mode:=range []string{"stats","trajectory"} {
            item,ok:=value.Analysis[mode]
            if !ok || item.Attempts<0 || item.Attempts>3 {http.Error(w,"Invalid replay status",502);return}
            switch item.State {case "queued","running","done","failed","pending","not_queued":default:http.Error(w,"Invalid replay status",502);return}
        }
        w.Header().Set("Content-Type","application/json")
        _=json.NewEncoder(w).Encode(value)
        return
    }
    data,digest,code,err:=fetchReplayTrajectory(r.Context(),replayHTTP,c,hash)
    if err!=nil {http.Error(w,"Replay trajectory unavailable",code);return}
    w.Header().Set("Content-Type","application/gzip")
    w.Header().Set("X-Trajectory-SHA256",digest)
    _,_=w.Write(data)
}

// Validate a bounded numeric-only header scoreboard. Its rows are not player slots.
func fetchRecordedScoreboard(ctx context.Context,client *http.Client,c replayConfig,hash string)([]byte,int,error){
    bad:=errors.New("invalid recorded scoreboard")
    if !replayHashPattern.MatchString(hash)||!replayOwnerPattern.MatchString(c.owner){return nil,400,bad}
    u:=*c.origin;u.Path="/v1/analysis/"+c.owner+"/"+hash+"/recorded-scoreboard";u.RawPath="";u.RawQuery=""
    req,err:=http.NewRequestWithContext(ctx,http.MethodGet,u.String(),nil)
    if err!=nil{return nil,503,bad}
    req.Header.Set("Authorization","Bearer "+c.token)
    req.Header.Set("Accept","application/json")
    res,err:=client.Do(req);if err!=nil{return nil,503,bad};defer res.Body.Close()
    if res.StatusCode==404{return nil,404,bad}
    if res.StatusCode!=200{return nil,503,bad}
    data,err:=io.ReadAll(io.LimitReader(res.Body,65537))
    if err!=nil||len(data)>65536{return nil,502,bad}
    var board map[string]json.RawMessage
    if json.Unmarshal(data,&board)!=nil||len(board)!=7{return nil,502,bad}
    exact:=func(m map[string]json.RawMessage,keys ...string)bool{
        if len(m)!=len(keys){return false};for _,k:=range keys{if _,ok:=m[k];!ok{return false}};return true
    }
    numeric:=func(raw json.RawMessage,max int64)bool{
        if string(raw)=="null"{return true};var n int64
        return len(raw)>0&&json.Unmarshal(raw,&n)==nil&&n>=0&&n<=max
    }
    var digest,kind,source string
    if !exact(board,"schema_version","kind","source","sha256","players","blue_score","orange_score")||
        string(board["schema_version"])!="1"||json.Unmarshal(board["sha256"],&digest)!=nil||digest!=hash||
        json.Unmarshal(board["kind"],&kind)!=nil||kind!="recorded_scoreboard"||
        json.Unmarshal(board["source"],&source)!=nil||source!="replay_header"||
        !numeric(board["blue_score"],2147483647)||!numeric(board["orange_score"],2147483647){return nil,502,bad}
    var rows []map[string]json.RawMessage
    if json.Unmarshal(board["players"],&rows)!=nil||len(rows)>64{return nil,502,bad}
    for i,p:=range rows{
        var row int
        if !exact(p,"row","team","score","goals","assists","saves","shots")||json.Unmarshal(p["row"],&row)!=nil||row!=i+1||!numeric(p["team"],1){return nil,502,bad}
        for _,k:=range []string{"score","goals","assists","saves","shots"}{if !numeric(p[k],2147483647){return nil,502,bad}}
    }
    // Reserialize the validated object rather than forwarding arbitrary raw JSON.
    safe,err:=json.Marshal(board);if err!=nil{return nil,502,bad}
    return safe,200,nil
}

// Preserve the exact committed summary bytes for checksum verification.
func fetchReplayStatistics(ctx context.Context,client *http.Client,c replayConfig,hash string)([]byte,int,error){
    bad:=errors.New("invalid replay statistics")
    if !replayHashPattern.MatchString(hash)||!replayOwnerPattern.MatchString(c.owner){return nil,400,bad}
    u:=*c.origin;u.Path="/v1/analysis/"+c.owner+"/"+hash;u.RawPath="";u.RawQuery=""
    req,err:=http.NewRequestWithContext(ctx,http.MethodGet,u.String(),nil)
    if err!=nil{return nil,503,bad}
    req.Header.Set("Authorization","Bearer "+c.token)
    req.Header.Set("Accept","application/json")
    res,err:=client.Do(req);if err!=nil{return nil,503,bad};defer res.Body.Close()
    if res.StatusCode==404{return nil,404,bad}
    if res.StatusCode!=200{return nil,503,bad}
    data,err:=io.ReadAll(io.LimitReader(res.Body,65537))
    if err!=nil||len(data)>65536{return nil,502,bad}
    var a replayAnalysis
    if json.Unmarshal(data,&a)!=nil||a.Schema!=1||a.Hash!=hash||a.Analyzer!="subtr-actor-1.0.0"||len(a.Players)<1||len(a.Players)>16{return nil,502,bad}
    for i,p:=range a.Players{if p.Slot!=i+1{return nil,502,bad}}
    return data,200,nil
}

type replayMapping struct {
    Schema int `json:"schema_version"`
    Kind string `json:"kind"`
    Hash string `json:"sha256"`
    StatsHash string `json:"stats_sha256"`
    TrajectoryHash string `json:"trajectory_sha256"`
    Slots []int `json:"trajectory_to_stats_slots"`
}

func fetchReplayMapping(ctx context.Context,client *http.Client,c replayConfig,hash string)(replayMapping,int,error){
    var m replayMapping
    bad:=errors.New("invalid replay mapping")
    if !replayHashPattern.MatchString(hash)||!replayOwnerPattern.MatchString(c.owner){return m,400,bad}
    u:=*c.origin;u.Path="/v1/analysis/"+c.owner+"/"+hash+"/player-mapping";u.RawPath="";u.RawQuery=""
    req,err:=http.NewRequestWithContext(ctx,http.MethodGet,u.String(),nil)
    if err!=nil{return m,503,bad}
    req.Header.Set("Authorization","Bearer "+c.token)
    req.Header.Set("Accept","application/json")
    res,err:=client.Do(req);if err!=nil{return m,503,bad};defer res.Body.Close()
    if res.StatusCode==404||res.StatusCode==409{return m,404,bad}
    if res.StatusCode!=200{return m,503,bad}
    data,err:=io.ReadAll(io.LimitReader(res.Body,1025))
    if err!=nil||len(data)>1024{return m,502,bad}
    decoder:=json.NewDecoder(strings.NewReader(string(data)));decoder.DisallowUnknownFields()
    if decoder.Decode(&m)!=nil||decoder.Decode(new(any))!=io.EOF||m.Schema!=2||m.Kind!="player_mapping"||m.Hash!=hash||!replayHashPattern.MatchString(m.StatsHash)||!replayHashPattern.MatchString(m.TrajectoryHash)||len(m.Slots)<1||len(m.Slots)>16{return m,502,bad}
    seen:=make(map[int]bool,len(m.Slots))
    for _,slot:=range m.Slots{if slot<1||slot>len(m.Slots)||seen[slot]{return m,502,bad};seen[slot]=true}
    return m,200,nil
}

func fetchReplayTrajectory(ctx context.Context,client *http.Client,c replayConfig,hash string)([]byte,string,int,error){
    bad:=errors.New("invalid trajectory response")
    if !replayHashPattern.MatchString(hash)||!replayOwnerPattern.MatchString(c.owner){return nil,"",400,bad}
    u:=*c.origin;u.Path="/v1/analysis/"+c.owner+"/"+hash+"/trajectory";u.RawPath="";u.RawQuery=""
    req,err:=http.NewRequestWithContext(ctx,http.MethodGet,u.String(),nil)
    if err!=nil{return nil,"",503,bad}
    req.Header.Set("Authorization","Bearer "+c.token)
    req.Header.Set("Accept","application/gzip")
    req.Header.Set("Accept-Encoding","identity")
    res,err:=client.Do(req);if err!=nil{return nil,"",503,bad};defer res.Body.Close()
    if res.StatusCode==404{return nil,"",404,bad}
    if res.StatusCode!=200{return nil,"",503,bad}
    digest:=res.Header.Get("X-Trajectory-SHA256")
    if !replayHashPattern.MatchString(digest)||res.Header.Get("Content-Type")!="application/gzip"||res.Header.Get("Content-Encoding")!=""||res.ContentLength>replayTrajectoryLimit{return nil,"",502,bad}
    data,err:=io.ReadAll(io.LimitReader(res.Body,replayTrajectoryLimit+1))
    if err!=nil||len(data)<2||len(data)>replayTrajectoryLimit||data[0]!=0x1f||data[1]!=0x8b{return nil,"",502,bad}
    sum:=sha256.Sum256(data)
    if !strings.EqualFold(hex.EncodeToString(sum[:]),digest){return nil,"",502,bad}
    return data,digest,200,nil
}

func registerRecordedReplay(mux *http.ServeMux) error {
    page,err:=betaFiles.ReadFile("web/beta/recorded.html");if err!=nil{return err}
    mux.HandleFunc("GET /beta/recorded/{hash}",func(w http.ResponseWriter,r *http.Request){
        w.Header().Set("Cache-Control","private, no-store")
        if !debugAuthorized(r){http.Redirect(w,r,"/beta",http.StatusSeeOther);return}
        if !replayHashPattern.MatchString(r.PathValue("hash")){http.NotFound(w,r);return}
        w.Header().Set("Content-Type","text/html; charset=utf-8")
        w.Header().Set("X-Content-Type-Options","nosniff")
        w.Header().Set("Referrer-Policy","no-referrer")
        w.Header().Set("Content-Security-Policy","default-src 'none'; script-src 'self' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'")
        _,_=w.Write(page)
    })
    for _,name:=range []string{"model.mjs","viewer.mjs","arena3d.mjs"}{
        data,err:=betaFiles.ReadFile("web/beta/replay-assets/"+name);if err!=nil{return err}
        mux.HandleFunc("GET /beta/replay-assets/"+name,func(w http.ResponseWriter,r *http.Request){
            w.Header().Set("Cache-Control","private, no-store")
            w.Header().Set("X-Content-Type-Options","nosniff")
            if !debugAuthorized(r){http.Error(w,"Unauthorized",401);return}
            w.Header().Set("Content-Type","text/javascript; charset=utf-8")
            _,_=w.Write(data)
        })
    }
    return nil
}

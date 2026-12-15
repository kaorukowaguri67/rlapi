package main

import (
 "context"
 "encoding/json"
 "fmt"
 "io"
 "net/http"
 "net/url"
 "os"
 "regexp"
 "sort"
 "strconv"
 "strings"
 "sync"
 "time"
)

var bcPlaylists=map[int]string{10:"ranked-duels",11:"ranked-doubles",13:"ranked-standard"}
var bcReplayID=regexp.MustCompile("^[a-zA-Z0-9_-]{1,100}$")
var bcClient=&http.Client{Timeout:12*time.Second,CheckRedirect:func(req *http.Request,via []*http.Request)error{return http.ErrUseLastResponse}}
var bcDebug=struct{
 sync.Mutex
 running bool
 next time.Time
 results map[int]bcDiagnostic
}{results:make(map[int]bcDiagnostic)}

type bcDiagnostic struct {
 Configured bool `json:"configured"`
 Playlist int `json:"playlist_id"`
 Season int `json:"season"`
 TestedAt int64 `json:"tested_at"`
 Result string `json:"result"`
 AccountType string `json:"account_type,omitempty"`
 PingHTTP int `json:"ping_http,omitempty"`
 ListHTTP int `json:"list_http,omitempty"`
 DetailHTTP int `json:"detail_http,omitempty"`
 Requests int `json:"requests"`
 Returned int `json:"replays_returned"`
 ControlHTTP int `json:"control_http,omitempty"`
 ControlReturned int `json:"control_returned"`
 ControlSeasons map[string]int `json:"control_seasons,omitempty"`
 ControlLatestDate string `json:"control_latest_date,omitempty"`
 ControlRankFields int `json:"control_rank_fields"`
 ControlMMRFields int `json:"control_mmr_fields"`
 ControlError string `json:"control_error,omitempty"`
 Matching int `json:"matching_public_replays"`
 UniquePlayers int `json:"unique_players"`
 PlayerObservations int `json:"player_observations"`
 RankFields int `json:"rank_field_observations"`
 MMRFields int `json:"mmr_field_observations"`
 RankedPlayers int `json:"unique_ranked_players"`
 DetailSampled int `json:"detail_replays_sampled"`
 DetailRankFields int `json:"detail_rank_fields"`
 DetailMMRFields int `json:"detail_mmr_fields"`
 Fields []string `json:"observed_rank_keys"`
 RankShape []string `json:"rank_value_shapes"`
 Coverage float64 `json:"rank_coverage_percent"`
 RetryAfter int64 `json:"retry_after_seconds,omitempty"`
 Note string `json:"note"`
}
type bcReplay struct {
 ID string `json:"id"`
 GameID string `json:"rocket_league_id"`
 Playlist string `json:"playlist_id"`
 Season int `json:"season"`
 SeasonType string `json:"season_type"`
 Date string `json:"date"`
 Visibility string `json:"visibility"`
 Blue struct{Players []map[string]json.RawMessage `json:"players"`} `json:"blue"`
 Orange struct{Players []map[string]json.RawMessage `json:"players"`} `json:"orange"`
}
type bcList struct{ Count int `json:"count"`; List []bcReplay `json:"list"` }
func bcRequest(ctx context.Context, token, path string, out interface{})(int,int64,error){
 req,e:=http.NewRequestWithContext(ctx,http.MethodGet,"https://ballchasing.com/api/"+path,nil)
 if e!=nil{return 0,0,fmt.Errorf("Unable to construct API request")}
 req.Header.Set("Authorization",token)
 req.Header.Set("Accept","application/json")
 req.Header.Set("User-Agent","RocketLeagueStatsDistribution/1.0")
 resp,e:=bcClient.Do(req)
 if e!=nil{return 0,0,fmt.Errorf("Ballchasing connection failed")}
 defer resp.Body.Close()
 retry:=int64(0)
 if v,e:=strconv.ParseInt(resp.Header.Get("Retry-After"),10,64);e==nil&&v>0{retry=v}
 if retry==0{if t,e:=http.ParseTime(resp.Header.Get("Retry-After"));e==nil&&t.After(time.Now()){retry=int64(time.Until(t).Seconds())+1}}
 if resp.StatusCode!=200{
  if resp.StatusCode==429&&retry==0{retry=300}
  return resp.StatusCode,retry,fmt.Errorf("Ballchasing HTTP %d",resp.StatusCode)
 }
 raw,e:=io.ReadAll(io.LimitReader(resp.Body,8<<20+1))
 if e!=nil||len(raw)>8<<20{return resp.StatusCode,0,fmt.Errorf("API response too large or unreadable")}
 if json.Unmarshal(raw,out)!=nil{return resp.StatusCode,0,fmt.Errorf("Invalid API JSON")}
 return resp.StatusCode,0,nil
}
func bcPublicMatch(r bcReplay,id,season int)bool{
 return r.Playlist==bcPlaylists[id]&&r.Season==season&&r.SeasonType=="free2play"&&r.Visibility=="public"
}
var bcRankKeys=[]string{"rank","rank_tier","tier","rank_id","rank_name","rank_division","division","mmr","rating","skill_rating"}
func bcPresent(v json.RawMessage)bool{
 s:=strings.TrimSpace(string(v));return s!=""&&s!="null"&&s!="false"&&s!="\"\""&&s!="{}"&&s!="[]"
}
func bcShape(v json.RawMessage)string{
 var obj map[string]json.RawMessage
 if json.Unmarshal(v,&obj)==nil&&obj!=nil{
  keys:=[]string{}
  for _,k:=range []string{"id","name","tier","division","rank","rank_id","rank_name","value","mmr","confirmed","verified","status"}{if _,ok:=obj[k];ok{keys=append(keys,k)}}
  return "object("+strings.Join(keys,",")+")"
 }
 var str string;if json.Unmarshal(v,&str)==nil{return "string"}
 var n float64;if json.Unmarshal(v,&n)==nil{return "number"}
 return "other"
}
// Report field presence, not inferred tiers: the API docs do not specify the rank schema.
// Raw player identifiers, names and rank values never leave this process.
func bcInspect(r bcReplay,players,ranked,keys,shapes map[string]bool)(observations,ranks,mmrs int){
 for _,team:=range [][]map[string]json.RawMessage{r.Blue.Players,r.Orange.Players}{
  for _,p:=range team{
   var id struct{Platform string `json:"platform"`; ID string `json:"id"`}
   _=json.Unmarshal(p["id"],&id)
   if id.Platform==""||id.ID==""||strings.EqualFold(id.Platform,"bot"){continue}
   key:=id.Platform+":"+id.ID;players[key]=true;observations++
   hasRank,hasMMR:=false,false
   for _,k:=range bcRankKeys{
    v:=p[k];if !bcPresent(v){continue}
    keys[k]=true;shapes[k+":"+bcShape(v)]=true
    switch k{case "rank","rank_tier","rank_id","rank_name","tier":hasRank=true
    case "mmr","rating","skill_rating":hasMMR=true}
   }
   if hasRank{ranks++;ranked[key]=true};if hasMMR{mmrs++}
  }
 }
 return
}
func bcSorted(m map[string]bool)[]string{
 a:=make([]string,0,len(m));for k:=range m{a=append(a,k)};sort.Strings(a);return a
}
func bcRun(ctx context.Context,id int,token string)bcDiagnostic{
 d:=bcDiagnostic{Configured:token!="",Playlist:id,TestedAt:time.Now().Unix(),Result:"Not tested",Fields:[]string{},RankShape:[]string{},Note:"No replay files downloaded. Rank fields are diagnostic only; no population estimates are published."}
 if token==""{d.Result="Set BALLCHASING_API_TOKEN on Render";return d}
 var ping struct{Type string `json:"type"`}
 var e error
 d.Requests++;d.PingHTTP,d.RetryAfter,e=bcRequest(ctx,token,"",&ping)
 if e!=nil{d.Result=e.Error();return d}
 switch ping.Type{case "regular","gold","diamond","champion","gc","legend","org","bot":d.AccountType=ping.Type
 default:d.AccountType="unknown"}
 seasonText:=strings.TrimPrefix(currentSeason(time.Now().UTC()),"Season ")
 season,e:=strconv.Atoi(seasonText)
 if e!=nil||season<1||season>999{d.Result="Current game season unavailable";return d};d.Season=season
 q:=url.Values{"playlist":{bcPlaylists[id]},"season":{"f"+strconv.Itoa(season)},"count":{"200"},"sort-by":{"replay-date"},"sort-dir":{"desc"}}
 var list bcList
 select{case <-ctx.Done():d.Result="Diagnostic timed out";return d;case <-time.After(time.Second):}
 d.Requests++;d.ListHTTP,d.RetryAfter,e=bcRequest(ctx,token,"replays?"+q.Encode(),&list)
 if e!=nil{d.Result=e.Error();return d}
 d.Returned=len(list.List)
 // If the new season has no results, test the latest replay dates without
 // a season filter. Historical observations are never current-season samples.
 if d.Returned==0{
  select{case <-ctx.Done():d.Result="Diagnostic timed out";return d;case <-time.After(time.Second):}
  q.Del("season");q.Set("count","50")
  var control bcList
  d.Requests++;d.ControlHTTP,d.RetryAfter,e=bcRequest(ctx,token,"replays?"+q.Encode(),&control)
  if e!=nil{d.ControlError=e.Error();d.Result="Current-season list empty; control request failed";return d}
  d.ControlReturned=len(control.List);d.ControlSeasons=map[string]int{}
  cp,cr,ck,cs:=map[string]bool{},map[string]bool{},map[string]bool{},map[string]bool{}
  latest:=time.Time{}
  for _,r:=range control.List{
   if r.Visibility!="public"||r.Playlist!=bcPlaylists[id]{continue}
   label:="unknown";if r.Season>0&&r.SeasonType=="free2play"{label="f"+strconv.Itoa(r.Season)}
   d.ControlSeasons[label]++
   if ts,err:=time.Parse(time.RFC3339,r.Date);err==nil&&ts.After(latest){latest=ts}
   _,ranks,mmrs:=bcInspect(r,cp,cr,ck,cs);d.ControlRankFields+=ranks;d.ControlMMRFields+=mmrs
  }
  if !latest.IsZero(){d.ControlLatestDate=latest.UTC().Format(time.RFC3339)}
  d.Fields=bcSorted(ck);d.RankShape=bcSorted(cs)
  switch{
  case d.ControlSeasons["f"+strconv.Itoa(season)]>0:d.Result="Season-filtered list empty, but unfiltered results include current season"
  case d.ControlReturned==0:d.Result="Both current-season and unfiltered replay lists are empty"
  default:d.Result="Current season empty; latest replay sample is historical or season unrecognized"
  }
  return d
 }
 players,ranked,keys,shapes,seen:=map[string]bool{},map[string]bool{},map[string]bool{},map[string]bool{},map[string]bool{}
 details:=[]string{}
 for _,r:=range list.List{
  if !bcPublicMatch(r,id,season){continue}
  match:=r.GameID;if match==""{match=r.ID};if match==""||seen[match]{continue};seen[match]=true;d.Matching++
  o,ranks,mmrs:=bcInspect(r,players,ranked,keys,shapes);d.PlayerObservations+=o;d.RankFields+=ranks;d.MMRFields+=mmrs
  if len(details)<2&&bcReplayID.MatchString(r.ID){details=append(details,r.ID)}
 }
 d.UniquePlayers=len(players);d.RankedPlayers=len(ranked)
 if d.UniquePlayers>0{d.Coverage=float64(d.RankedPlayers)*100/float64(d.UniquePlayers)}
 // Inspect only two public replay detail responses when list lacks rank fields.
 // These are separate diagnostic counts, not added to the list sample.
 if d.RankFields==0 {
  for _,rid:=range details{
   select{case <-ctx.Done():d.Result="Diagnostic timed out";return d;case <-time.After(time.Second):}
   var detail bcReplay;d.Requests++;d.DetailHTTP,d.RetryAfter,e=bcRequest(ctx,token,"replays/"+rid,&detail)
   if e!=nil{d.Result=e.Error();break}
   if !bcPublicMatch(detail,id,season){continue}
   d.DetailSampled++;_,ranks,mmrs:=bcInspect(detail,map[string]bool{},map[string]bool{},keys,shapes)
   d.DetailRankFields+=ranks;d.DetailMMRFields+=mmrs
  }
 }
 d.Fields=bcSorted(keys);d.RankShape=bcSorted(shapes)
 if e!=nil{return d}
 switch{
 case d.Matching==0:d.Result="API connected; no matching public replays"
 case d.RankFields==0&&d.DetailRankFields==0:d.Result="API connected; no player rank fields in tested sample"
 default:d.Result="API connected; rank fields found (schema needs validation)"
 }
 return d
}
func ballchasingDebugHandler(w http.ResponseWriter,r *http.Request){
 w.Header().Set("Cache-Control","no-store")
 id,ok:=rankingPlaylist(r);if !ok{writeJSON(w,400,map[string]string{"error":"Choose 1v1, 2v2 or 3v3"});return}
 token:=strings.TrimSpace(os.Getenv("BALLCHASING_API_TOKEN"))
 if r.Method==http.MethodPost&&!debugSameOrigin(r){writeJSON(w,403,map[string]string{"error":"Same-origin HTTPS required"});return}
 bcDebug.Lock()
 if r.Method==http.MethodGet||bcDebug.running||time.Now().Before(bcDebug.next){
  d,found:=bcDebug.results[id];next,running:=bcDebug.next,bcDebug.running;bcDebug.Unlock()
  var data interface{};if found{data=d}
  writeJSON(w,200,map[string]interface{}{"configured":token!="","attempted":false,"running":running,"next_retry_at":next.Unix(),"diagnostic":data});return
 }
 bcDebug.running=true;bcDebug.next=time.Now().Add(2*time.Minute);bcDebug.Unlock()
 ctx,cancel:=context.WithTimeout(r.Context(),50*time.Second);defer cancel()
 d:=bcRun(ctx,id,token)
 bcDebug.Lock()
 bcDebug.results[id]=d
 if d.RetryAfter>0&&time.Now().Add(time.Duration(d.RetryAfter)*time.Second).After(bcDebug.next){bcDebug.next=time.Now().Add(time.Duration(d.RetryAfter)*time.Second)}
 bcDebug.running=false;next:=bcDebug.next;bcDebug.Unlock()
 writeJSON(w,200,map[string]interface{}{"configured":token!="","attempted":true,"running":false,"next_retry_at":next.Unix(),"diagnostic":d})
}

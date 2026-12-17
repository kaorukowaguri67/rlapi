package main

import (
 "context"
 "crypto/hmac"
 "crypto/sha256"
 "crypto/subtle"
 "encoding/hex"
 "encoding/json"
 "fmt"
 "io"
 "net/http"
 "net/url"
 "os"
 "regexp"
 "strconv"
 "strings"
 "time"
)

func rankingHistoryKey(id string) string {
 secret:=os.Getenv("AUTH_BRIDGE_SECRET")
 if id==""||secret==""{return ""}
 mac:=hmac.New(sha256.New,[]byte(secret));_,_=mac.Write([]byte("ranking-history-v1:"+id))
 return hex.EncodeToString(mac.Sum(nil))
}
var rankingSeasonPattern=regexp.MustCompile("^Season [1-9][0-9]{0,2}$")
var rankingBridgeClient=&http.Client{Timeout:5*time.Second,CheckRedirect:func(req *http.Request,via []*http.Request)error{return http.ErrUseLastResponse}}
func rankingBridge(ctx context.Context,method,path string,payload interface{})([]byte,error){
 base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
 secret:=os.Getenv("AUTH_BRIDGE_SECRET")
 if base==""||secret==""{return nil,fmt.Errorf("ranking bridge not configured")}
 var body io.Reader
 if payload!=nil{encoded,e:=json.Marshal(payload);if e!=nil{return nil,e};body=strings.NewReader(string(encoded))}
 req,e:=http.NewRequestWithContext(ctx,method,base+path,body);if e!=nil{return nil,e}
 req.Header.Set("Authorization","Bearer "+secret);req.Header.Set("Content-Type","application/json")
 res,e:=rankingBridgeClient.Do(req);if e!=nil{return nil,e};defer res.Body.Close()
 if res.StatusCode!=http.StatusOK{return nil,fmt.Errorf("ranking bridge HTTP %d",res.StatusCode)}
 raw,e:=io.ReadAll(io.LimitReader(res.Body,(2<<20)+1))
 if e!=nil||len(raw)>2<<20||!json.Valid(raw){return nil,fmt.Errorf("invalid ranking response")}
 return raw,nil
}
type rankingSnapshot struct {
 Playlist int `json:"playlist"`
 Season string `json:"season"`
 ObservedAt int64 `json:"observed_at"`
 Scope string `json:"scope"`
 Position int `json:"position,omitempty"`
 Ratings map[string]int `json:"ratings"`
}
func rankingSnapshotFor(d boardResult) (rankingSnapshot,bool) {
 out:=rankingSnapshot{Playlist:d.Playlist,Season:d.Season,ObservedAt:d.FetchedAt.Unix(),Ratings:map[string]int{}}
 if d.Stale||!rankingSeasonPattern.MatchString(d.Season){return out,false}
 var chosen *boardGroup
 for i:=range d.Groups{g:=&d.Groups[i];if g.Global{chosen=g;out.Scope="global_list";break};if g.Platform=="Combined returned players"{chosen=g;out.Scope="combined_returned"}}
 if chosen==nil||chosen.ConflictCount>0||len(chosen.Players)==0{return out,false}
 for _,p:=range chosen.Players{if p.historyKey!=""&&(p.Position<=100||p.Tracked){out.Ratings[p.historyKey]=p.MMR}}
 // A tracked account's directly observed rating is useful even outside the
 // returned list. It must never be used to manufacture a global position.
 if p:=d.Tracked;p!=nil&&p.Tracked&&p.historyKey!=""&&p.MMR>=0&&p.MMR<=10000&&len(out.Ratings)>0{
  if previous,exists:=out.Ratings[p.historyKey];exists&&previous!=p.MMR{return out,false}
  if len(out.Ratings)<101{out.Ratings[p.historyKey]=p.MMR}
 }
 if out.Scope=="global_list"&&d.ListedGlobalPosition>0{out.Position=d.ListedGlobalPosition}
 return out,len(out.Ratings)>0
}
func enrichRankingChanges(d *boardResult){
 if !rankingSeasonPattern.MatchString(d.Season){return}
 ctx,cancel:=context.WithTimeout(context.Background(),3*time.Second);defer cancel()
 raw,e:=rankingBridge(ctx,http.MethodGet,"/internal/ranking-snapshot?playlist="+strconv.Itoa(d.Playlist)+"&season="+url.QueryEscape(d.Season)+"&baseline=1",nil)
 if e!=nil{return}
 var result struct{ Baseline *rankingSnapshot `json:"baseline"` }
 if json.Unmarshal(raw,&result)!=nil||result.Baseline==nil||result.Baseline.Season!=d.Season||result.Baseline.Playlist!=d.Playlist{return}
 base:=result.Baseline
 if base.ObservedAt>d.FetchedAt.Unix()-7*86400||base.ObservedAt<d.FetchedAt.Unix()-8*86400{return}
 matched:=false
 for i:=range d.Groups{
  g:=&d.Groups[i];scope:="";if g.Global{scope="global_list"}else if g.Platform=="Combined returned players"{scope="combined_returned"}
  if scope!=base.Scope||g.ConflictCount>0{continue}
  matched=true
  for j:=range g.Players{p:=&g.Players[j];if before,ok:=base.Ratings[p.historyKey];ok&&p.historyKey!=""&&before>=0&&before<=10000{delta:=p.MMR-before;p.Change7D=&delta}}
 }
 if p:=d.Tracked;matched&&p!=nil&&p.Tracked&&p.historyKey!=""{
  if before,ok:=base.Ratings[p.historyKey];ok&&before>=0&&before<=10000{delta:=p.MMR-before;p.Change7D=&delta}
 }
}
func rankingPlaylist(r *http.Request)(int,bool){
 n,e:=strconv.Atoi(r.URL.Query().Get("playlist"));return n,e==nil&&(n==10||n==11||n==13)
}
func rankingReadHandler(path string) http.HandlerFunc {
 return func(w http.ResponseWriter,r *http.Request){
  playlist,ok:=rankingPlaylist(r);if !ok{writeJSON(w,http.StatusBadRequest,map[string]string{"error":"Choose playlist 10, 11 or 13"});return}
  raw,e:=rankingBridge(r.Context(),http.MethodGet,path+"?playlist="+strconv.Itoa(playlist),nil)
  if e!=nil{writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Ranking data unavailable"});return}
  w.Header().Set("Content-Type","application/json");w.Header().Set("Cache-Control","no-store");_,_=w.Write(raw)
 }
}
// A legacy duplicate response is not evidence of a successful daily write.
func rankingAcknowledgment(raw []byte) string {
 var ack struct{Status string `json:"status"`;Confirmed bool `json:"confirmed"`}
 if json.Unmarshal(raw,&ack)!=nil{return ""}
 if ack.Status=="recorded"{return ack.Status}
 // Normalize proven duplicates for older daily collectors that only recognize recorded.
 if ack.Status=="already_recorded"&&ack.Confirmed{return "recorded"}
 return ""
}
func (a *App) collectRankingSnapshots(w http.ResponseWriter,r *http.Request){
 secret:=os.Getenv("AUTH_BRIDGE_SECRET")
 if secret==""||subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")),[]byte("Bearer "+secret))!=1{writeJSON(w,http.StatusUnauthorized,map[string]string{"error":"Unauthorized"});return}
 result:=map[string]string{}
 for _,playlist:=range []int{10,11,13}{
  if r.Context().Err()!=nil{break}
  d,e:=a.fetchLeaderboardContext(r.Context(),playlist);key:=strconv.Itoa(playlist)
  if e!=nil{result[key]="unavailable";continue}
  snapshot,ok:=rankingSnapshotFor(d);if !ok{result[key]="no verified snapshot";continue}
  raw,e:=rankingBridge(r.Context(),http.MethodPost,"/internal/ranking-snapshot",snapshot)
  if e!=nil{result[key]="storage unavailable";continue}
  status:=rankingAcknowledgment(raw)
  if status==""{result[key]="storage unavailable";continue}
  result[key]=status
 }
 writeJSON(w,http.StatusOK,result)
}


// Owner-only distribution debug bridge; manual and scheduled requests share D1 claims.
var distributionDebugClient=&http.Client{Timeout:65*time.Second,CheckRedirect:func(req *http.Request,via []*http.Request)error{return http.ErrUseLastResponse}}
var distributionVersionHost=regexp.MustCompile("^(?:[a-f0-9]{7,8}|master)-rocketleagueapi\\.kaorukowaguri6767\\.workers\\.dev$")
func distributionDebugBase(production,override string)(string,error){
 if override==""{return production,nil}
 u,e:=url.Parse(override)
 if e!=nil||u.Scheme!="https"||u.User!=nil||!distributionVersionHost.MatchString(u.Host)||u.RawQuery!=""||u.Fragment!=""||(u.Path!=""&&u.Path!="/"){return "",fmt.Errorf("invalid distribution version URL")}
 return "https://"+u.Host,nil
}
func distributionDebugHandler(w http.ResponseWriter,r *http.Request){
 w.Header().Set("Cache-Control","no-store")
 if r.Method==http.MethodPost&&!debugSameOrigin(r){writeJSON(w,http.StatusForbidden,map[string]string{"error":"Same-origin HTTPS required"});return}
 playlist:=r.URL.Query().Get("playlist")
 if playlist==""{playlist="all"}
 if playlist!="all"&&playlist!="10"&&playlist!="11"&&playlist!="13"{writeJSON(w,http.StatusBadRequest,map[string]string{"error":"Invalid playlist"});return}
 base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
 secret:=os.Getenv("AUTH_BRIDGE_SECRET")
 if base==""||secret==""{writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Cloudflare bridge not configured"});return}
 base,baseErr:=distributionDebugBase(base,strings.TrimSpace(os.Getenv("DISTRIBUTION_DEBUG_VERSION_URL")))
 if baseErr!=nil{writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Invalid distribution debug version URL"});return}
 req,e:=http.NewRequestWithContext(r.Context(),r.Method,base+"/internal/rank-distribution/debug?playlist="+url.QueryEscape(playlist),nil)
 if e!=nil{writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Cloudflare request unavailable"});return}
 req.Header.Set("Authorization","Bearer "+secret)
 resp,e:=distributionDebugClient.Do(req)
 if e!=nil{writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Cloudflare connection failed; check status before retrying"});return}
 defer resp.Body.Close()
 raw,e:=io.ReadAll(io.LimitReader(resp.Body,128<<10))
 if e!=nil{writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Cloudflare response unavailable"});return}
 if resp.StatusCode!=http.StatusOK||!json.Valid(raw){writeJSON(w,http.StatusBadGateway,map[string]string{"error":fmt.Sprintf("Cloudflare debug endpoint HTTP %d; verify Worker deployment",resp.StatusCode)});return}
 w.Header().Set("Content-Type","application/json");_,_=w.Write(raw)
}


type distributionReadEnvelope struct {
 Data *struct {
  PlaylistID int `json:"playlist_id"`
  PlaylistVerified bool `json:"playlist_verified"`
  Season int `json:"season"`
  SeasonVerified bool `json:"season_verified"`
  SeasonConfirmation string `json:"season_confirmation"`
  FetchedAt int64 `json:"fetched_at"`
  CollectionMethod string `json:"collection_method"`
 } `json:"data"`
}
func distributionImportBridge(ctx context.Context, method string, playlist int, body io.Reader)([]byte,int,error){
 base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
 secret:=os.Getenv("AUTH_BRIDGE_SECRET")
 if base==""||secret==""{return nil,503,fmt.Errorf("Cloudflare bridge not configured")}
 base,e:=distributionDebugBase(base,strings.TrimSpace(os.Getenv("DISTRIBUTION_DEBUG_VERSION_URL")))
 if e!=nil{return nil,503,e}
 req,e:=http.NewRequestWithContext(ctx,method,base+"/internal/rank-distribution/import?playlist="+strconv.Itoa(playlist),body)
 if e!=nil{return nil,503,e}
 req.Header.Set("Authorization","Bearer "+secret)
 req.Header.Set("Content-Type","application/json")
 client:=&http.Client{Timeout:5*time.Second,CheckRedirect:func(req *http.Request,via []*http.Request)error{return http.ErrUseLastResponse}}
 resp,e:=client.Do(req);if e!=nil{return nil,503,e};defer resp.Body.Close()
 raw,e:=io.ReadAll(io.LimitReader(resp.Body,128<<10))
 if e!=nil||!json.Valid(raw){return nil,502,fmt.Errorf("Invalid import response")}
 return raw,resp.StatusCode,nil
}
func distributionImportHandler(w http.ResponseWriter,r *http.Request){
 w.Header().Set("Cache-Control","no-store")
 if !debugSameOrigin(r){writeJSON(w,403,map[string]string{"error":"Same-origin HTTPS required"});return}
 playlist,ok:=rankingPlaylist(r);if !ok{writeJSON(w,400,map[string]string{"error":"Choose one playlist"});return}
 r.Body=http.MaxBytesReader(w,r.Body,140000)
 raw,e:=io.ReadAll(r.Body);if e!=nil||!json.Valid(raw){writeJSON(w,400,map[string]string{"error":"Invalid or oversized import"});return}
 data,status,e:=distributionImportBridge(r.Context(),http.MethodPost,playlist,strings.NewReader(string(raw)))
 if e!=nil{writeJSON(w,503,map[string]string{"error":"Import bridge unavailable; verify Worker upload"});return}
 w.Header().Set("Content-Type","application/json");w.WriteHeader(status);_,_=w.Write(data)
}
func distributionPublicHandler(w http.ResponseWriter,r *http.Request){
 playlist,ok:=rankingPlaylist(r);if !ok{writeJSON(w,400,map[string]string{"error":"Choose playlist 10, 11 or 13"});return}
 // Both reads are cache-only; an imported result can never trigger a Tracker request.
 type result struct{raw []byte; ok bool}
 production, imported:=make(chan result,1),make(chan result,1)
 go func(){raw,e:=rankingBridge(r.Context(),http.MethodGet,"/rank-distribution?playlist="+strconv.Itoa(playlist),nil);production<-result{raw,e==nil&&json.Valid(raw)}}()
 go func(){raw,status,e:=distributionImportBridge(r.Context(),http.MethodGet,playlist,nil);imported<-result{raw,e==nil&&status==200}}()
 p,i:=<-production,<-imported
 var prod,imp distributionReadEnvelope
 _=json.Unmarshal(p.raw,&prod);_=json.Unmarshal(i.raw,&imp)
 pd,id:=prod.Data,imp.Data
 validProd:=p.ok&&pd!=nil&&pd.PlaylistID==playlist&&pd.PlaylistVerified&&pd.SeasonVerified
 validImport:=i.ok&&id!=nil&&id.PlaylistID==playlist&&id.PlaylistVerified&&id.CollectionMethod=="owner-pasted-table"&&(id.SeasonVerified||id.SeasonConfirmation=="owner")
 raw:=p.raw
 if validImport&&(!validProd||id.Season>pd.Season||(id.Season==pd.Season&&id.FetchedAt>pd.FetchedAt)){raw=i.raw}else if !p.ok{writeJSON(w,503,map[string]string{"error":"Rank distribution unavailable"});return}
 w.Header().Set("Content-Type","application/json");w.Header().Set("Cache-Control","no-store");_,_=w.Write(raw)
}

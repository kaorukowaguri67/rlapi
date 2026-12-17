package main

import (
 "context"
 "encoding/json"
 "fmt"
 "math"
 "net/http"
 "strconv"
 "sort"
 "strings"
 "sync"
 "time"

 "github.com/dank/rlapi"
)

type boardPlayer struct {
 Position int `json:"position"`
 Name string `json:"name"`
 Platform string `json:"platform,omitempty"`
 MMR int `json:"mmr"`
 Tracked bool `json:"tracked"`
 SteamProfileURL string `json:"steam_profile_url,omitempty"`
 Change7D *int `json:"change_7d,omitempty"`
 historyKey string
}
const boardDisplayLimit = 1000

type boardGroup struct {
 Platform string `json:"platform"`
 Players []boardPlayer `json:"players"`
 Global bool `json:"global"`
 ReturnedCount int `json:"returned_count"`
 ValidCount int `json:"valid_count"`
 DuplicateCount int `json:"duplicate_count"`
 ConflictCount int `json:"conflict_count"`
}
type boardResult struct {
 Playlist int `json:"playlist"`
 DisplayLimit int `json:"display_limit"`
 Groups []boardGroup `json:"groups"`
 Tracked *boardPlayer `json:"tracked,omitempty"`
 CombinedPosition int `json:"combined_position,omitempty"`
 ListedGlobalPosition int `json:"listed_global_position,omitempty"`
 Season string `json:"season,omitempty"`
 FetchedAt time.Time `json:"fetched_at"`
 Stale bool `json:"stale"`
}
var leaderboardCache = struct {
 sync.Mutex
 values map[int]boardResult
 retry map[int]time.Time
}{values:make(map[int]boardResult),retry:make(map[int]time.Time)}

func boardGlobal(platform string) bool {
 switch strings.ToLower(strings.TrimSpace(platform)) {
 case "all","global","crossplay","allplatforms","all platforms","cross-platform": return true
 }
 return false
}
// A Steam player ID is a public SteamID64; never guess profiles for Epic or console names.
func boardSteamProfileURL(player rlapi.PlayerID) string {
 platform,id,err:=rlapi.ParsePlayerID(string(player))
 if err!=nil||platform!=rlapi.PlatformSteam||len(id)!=17{return ""}
 for _,c:=range id{if c<'0'||c>'9'{return ""}}
 n,err:=strconv.ParseUint(id,10,64)
 if err!=nil||n<76561197960265728||n>76561202255233023{return ""}
 return "https://steamcommunity.com/profiles/"+id
}
// Platform comes from the game account ID, not the player's display name.
func boardPlayerPlatform(player rlapi.PlayerID) string {
 platform,_,err:=rlapi.ParsePlayerID(string(player))
 if err!=nil{return ""}
 switch strings.ToLower(string(platform)){
 case "steam":return "Steam"
 case "epic","epicgames":return "Epic"
 case "xbox","xboxone","xboxseries","xboxlive":return "Xbox"
 case "ps4","ps5","psn","playstation":return "PlayStation"
 case "switch","nintendoswitch":return "Switch"
 default:return ""
 }
}
func boardMMR(v float64) int { return int(math.Round(v*20+100)) }
func validBoardMMR(v float64) bool { return !math.IsNaN(v)&&!math.IsInf(v,0)&&v*20+100>=0&&v*20+100<=10000 }
// Canonical platform account identity; do not merge linked accounts across platforms.
func boardAccountKey(player rlapi.PlayerID) string {
 platform,id,err:=rlapi.ParsePlayerID(string(player))
 if err!=nil||platform==""||id==""{return ""}
 p:=strings.ToLower(string(platform))
 if p=="epic"||p=="epicgames"{p="epic";id=strings.ToLower(id)}
 return p+"|"+id
}
func rankBoardPlayers(input []rlapi.LeaderboardPlayer)([]rlapi.LeaderboardPlayer,int,int){
 unique:=map[string]rlapi.LeaderboardPlayer{}
 duplicates,conflicts:=0,0
 for _,p:=range input{
  key:=boardAccountKey(p.PlayerID)
  if key==""||!validBoardMMR(p.MMR){continue}
  if old,ok:=unique[key];ok{duplicates++;if old.MMR!=p.MMR{conflicts++};continue}
  // Keep first observation when the same API response supplies conflicting values.
  unique[key]=p
 }
 out:=make([]rlapi.LeaderboardPlayer,0,len(unique))
 for _,p:=range unique{out=append(out,p)}
 sort.Slice(out,func(i,j int)bool{if out[i].MMR==out[j].MMR{return boardAccountKey(out[i].PlayerID)<boardAccountKey(out[j].PlayerID)};return out[i].MMR>out[j].MMR})
 return out,duplicates,conflicts
}
// A listed ordinal is only trustworthy when the returned global list is complete
// with respect to its own rows and the tracked score is not tied.
func verifiedListedPosition(players []rlapi.LeaderboardPlayer, index, returned, duplicates, conflicts int) int {
 if index<0||index>=len(players)||len(players)!=returned||duplicates!=0||conflicts!=0{return 0}
 if index>0&&players[index-1].MMR==players[index].MMR{return 0}
 if index+1<len(players)&&players[index+1].MMR==players[index].MMR{return 0}
 return index+1
}
func (a *App) fetchLeaderboard(playlist int) (boardResult,error) {
 return a.fetchLeaderboardContext(context.Background(),playlist)
}
func (a *App) fetchLeaderboardContext(parent context.Context,playlist int) (boardResult,error) {
 if err:=parent.Err();err!=nil{return boardResult{},err}
 a.mu.Lock()
 defer a.mu.Unlock()
 if err:=parent.Err();err!=nil{return boardResult{},err}
 if err:=a.ensureAuthLocked();err!=nil{return boardResult{},err}
 ctx,cancel:=context.WithTimeout(parent,20*time.Second)
 defer cancel()
 if err:=ctx.Err();err!=nil{return boardResult{},err}
 id:=rlapi.PlayerID(rankPlayerID)
 b,err:=a.rpc.GetSkillLeaderboard(ctx,rlapi.PlaylistID(playlist),false)
 if err!=nil{return boardResult{},err}
 if b==nil{return boardResult{},fmt.Errorf("missing leaderboard response")}
 out:=boardResult{Playlist:playlist,DisplayLimit:boardDisplayLimit,Groups:[]boardGroup{},FetchedAt:time.Now().UTC()}
 out.Season=currentSeason(out.FetchedAt)
 // The documented Value field is not an ordinal rank. Never use it as one.
 // Sort the actual returned scores, retaining full precision before rounding.
 combined:=[]rlapi.LeaderboardPlayer{}
 trackedKey:=boardAccountKey(id)
 hasGlobal:=false
 for _,group:=range b.Platforms {
  g:=boardGroup{Platform:group.Platform,Global:boardGlobal(group.Platform),Players:[]boardPlayer{},ReturnedCount:len(group.Players)}
  combined=append(combined,group.Players...)
  players,duplicates,conflicts:=rankBoardPlayers(group.Players)
  g.DuplicateCount,g.ConflictCount=duplicates,conflicts
  position:=0
  for _,p:=range players {
   position++
   row:=boardPlayer{Position:position,Name:p.PlayerName,Platform:boardPlayerPlatform(p.PlayerID),MMR:boardMMR(p.MMR),Tracked:trackedKey!=""&&boardAccountKey(p.PlayerID)==trackedKey,SteamProfileURL:boardSteamProfileURL(p.PlayerID),historyKey:rankingHistoryKey(boardAccountKey(p.PlayerID))}
   if row.Tracked&&(out.Tracked==nil||g.Global){copy:=row;if !g.Global{copy.Position=0};out.Tracked=&copy;if g.Global{out.ListedGlobalPosition=verifiedListedPosition(players,position-1,len(group.Players),duplicates,conflicts)}}
   if position<=boardDisplayLimit||row.Tracked{g.Players=append(g.Players,row)}
  }
  g.ValidCount=position
  if len(g.Players)>0{out.Groups=append(out.Groups,g);hasGlobal=hasGlobal||g.Global}
 }
 if len(out.Groups)==0{return boardResult{},fmt.Errorf("empty leaderboard response")}
 if !hasGlobal {
  players,duplicates,conflicts:=rankBoardPlayers(combined)
  g:=boardGroup{Platform:"Combined returned players",Players:[]boardPlayer{},ReturnedCount:len(combined),ValidCount:len(players),DuplicateCount:duplicates,ConflictCount:conflicts}
  for i,p:=range players{
   row:=boardPlayer{Position:i+1,Name:p.PlayerName,Platform:boardPlayerPlatform(p.PlayerID),MMR:boardMMR(p.MMR),Tracked:trackedKey!=""&&boardAccountKey(p.PlayerID)==trackedKey,SteamProfileURL:boardSteamProfileURL(p.PlayerID),historyKey:rankingHistoryKey(boardAccountKey(p.PlayerID))}
   if row.Tracked{out.CombinedPosition=i+1;copy:=row;out.Tracked=&copy}
   if i<boardDisplayLimit||row.Tracked{g.Players=append(g.Players,row)}
  }
  out.Groups=append([]boardGroup{g},out.Groups...)
 }
 if rankPlayerID!=""&&out.Tracked==nil{
  if value,e:=a.rpc.GetSkillLeaderboardValueForUser(ctx,rlapi.PlaylistID(playlist),id);e==nil&&value.HasSkill&&value.LeaderboardID==b.LeaderboardID&&validBoardMMR(value.MMR){
   out.Tracked=&boardPlayer{Name:"Tracked player",Platform:boardPlayerPlatform(id),MMR:boardMMR(value.MMR),Tracked:true,SteamProfileURL:boardSteamProfileURL(id),historyKey:rankingHistoryKey(trackedKey)}
  }
 }

 return out,nil
}

func (a *App) leaderboardHandler(w http.ResponseWriter,r *http.Request) {
 playlist,err:=strconv.Atoi(r.URL.Query().Get("playlist"))
 if err!=nil || (playlist!=10 && playlist!=11 && playlist!=13) {
  writeJSON(w,http.StatusBadRequest,map[string]string{"error":"Choose playlist 10, 11 or 13"});return
 }
 w.Header().Set("Cache-Control","no-store")
 if r.URL.Query().Get("probe")=="1" {a.serveRankProbe(w,playlist);return}
 leaderboardCache.Lock()
 defer leaderboardCache.Unlock()
 previous,ok:=leaderboardCache.values[playlist]
 if ok && time.Since(previous.FetchedAt)<2*time.Minute {writeJSON(w,http.StatusOK,previous);return}
 if time.Now().After(leaderboardCache.retry[playlist]) {
  fresh,e:=a.fetchLeaderboard(playlist)
  if e==nil {enrichRankingChanges(&fresh);rememberBoardAvatars(fresh);leaderboardCache.values[playlist]=fresh;writeJSON(w,http.StatusOK,fresh);return}
  leaderboardCache.retry[playlist]=time.Now().Add(30*time.Second)
 }
 if ok {previous.Stale=true;writeJSON(w,http.StatusOK,previous);return}
 writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Live leaderboard unavailable"})
}


// Diagnostic is fixed to the configured tracked account and a small control
// sample. No arbitrary player IDs, account identifiers, names, or raw errors
// are exposed. Cache both success and failure to bound the request rate.
var rankProbeCache=struct{
 sync.Mutex
 entries map[int]map[string]interface{}
 expires map[int]time.Time
}{entries:make(map[int]map[string]interface{}),expires:make(map[int]time.Time)}

func sanitizeRankProbe(v interface{},aliases map[string]string,depth int) interface{} {
 if depth>6{return nil}
 switch x:=v.(type){
 case map[string]interface{}:
  out:=map[string]interface{}{}
  for key,val:=range x{
   if alias,ok:=aliases[key];ok{out[alias]=sanitizeRankProbe(val,aliases,depth+1);continue}
   // Preserve response field names, never arbitrary account IDs or tokens.
   if len(key)==0||len(key)>40{continue}
   safe:=true
   for _,c:=range key{if !(c>='a'&&c<='z'||c>='A'&&c<='Z'||c=='_'){safe=false;break}}
   if !safe{continue}
   k:=strings.ToLower(key)
   if strings.Contains(k,"token")||strings.Contains(k,"secret")||strings.Contains(k,"email")||strings.Contains(k,"password"){continue}
   out[key]=sanitizeRankProbe(val,aliases,depth+1)
  }
  return out
 case []interface{}:
  out:=make([]interface{},0,len(x));for i,val:=range x{if i>=20{break};out=append(out,sanitizeRankProbe(val,aliases,depth+1))};return out
 case string:
  if alias,ok:=aliases[x];ok{return alias}
  return "[redacted]"
 case float64,bool,nil:return x
 default:return nil
 }
}
func decodedRankProbe(raw json.RawMessage,err error,aliases map[string]string) map[string]interface{}{
 if err!=nil{return map[string]interface{}{"ok":false,"status":"RPC failed or unavailable"}}
 var data interface{}
 if json.Unmarshal(raw,&data)!=nil{return map[string]interface{}{"ok":false,"status":"Invalid response"}}
 return map[string]interface{}{"ok":true,"result":sanitizeRankProbe(data,aliases,0)}
}
func (a *App) runRankProbe(playlist int) map[string]interface{} {
 out:=map[string]interface{}{"playlist":playlist,"checked_at":time.Now().UTC(),"status":"unavailable","note":"Raw numeric fields are observations, not verified worldwide ranks."}
 if rankPlayerID==""{out["status"]="tracked player not configured";return out}
 a.mu.Lock();defer a.mu.Unlock()
 if err:=a.ensureAuthLocked();err!=nil{out["status"]="game authentication unavailable";return out}
 ctx,cancel:=context.WithTimeout(context.Background(),25*time.Second);defer cancel()
 id:=rlapi.PlayerID(rankPlayerID);pid:=rlapi.PlaylistID(playlist)
 aliases:=map[string]string{string(id):"tracked_account"}
 ids:=[]rlapi.PlayerID{id}
 board,err:=a.rpc.GetSkillLeaderboard(ctx,pid,false)
 controls:=[]map[string]interface{}{}
 if err==nil&&board!=nil{
  // Choose controls from the same platform list (prefer an explicitly global list).
  var chosen *rlapi.PlatformLeaderboard
  for i:=range board.Platforms{g:=&board.Platforms[i];if len(g.Players)<2{continue};if chosen==nil||boardGlobal(g.Platform){chosen=g};if boardGlobal(g.Platform){break}}
  if chosen!=nil{
   players:=append([]rlapi.LeaderboardPlayer(nil),chosen.Players...)
   sort.SliceStable(players,func(i,j int)bool{return players[i].MMR>players[j].MMR})
   for _,index:=range []int{0,4,9}{
    if index>=len(players)||len(controls)>=2{continue};p:=players[index]
    if p.PlayerID==""||p.PlayerID==id||!validBoardMMR(p.MMR){continue}
    alias:=fmt.Sprintf("control_%d",len(controls)+1);if _,ok:=aliases[string(p.PlayerID)];ok{continue}
    aliases[string(p.PlayerID)]=alias;ids=append(ids,p.PlayerID)
    controls=append(controls,map[string]interface{}{"account":alias,"listed_position":index+1,"mmr":boardMMR(p.MMR),"leaderboard_value":p.Value})
   }
   out["control_scope"]=chosen.Platform;out["control_scope_global"]=boardGlobal(chosen.Platform)
  }
 }
 out["controls"]=controls
 raw,e:=a.rpc.ProbeSkillLeaderboardRanks(ctx,pid,ids)
 out["rank_for_users"]=decodedRankProbe(raw,e,aliases)
 values:=map[string]interface{}{}
 var trackedSkill rlapi.GetSkillLeaderboardValueForUserResponse
 trackedSkillOK:=false
 for _,player:=range ids{
  raw,e:=a.rpc.ProbeSkillLeaderboardValue(ctx,pid,player)
  values[aliases[string(player)]]=decodedRankProbe(raw,e,aliases)
  if player==id&&e==nil&&json.Unmarshal(raw,&trackedSkill)==nil&&trackedSkill.HasSkill&&validBoardMMR(trackedSkill.MMR)&&board!=nil&&trackedSkill.LeaderboardID==board.LeaderboardID{trackedSkillOK=true}
 }
 out["value_for_user"]=values
 platform,account,parseErr:=rlapi.ParsePlayerID(string(id))
 if parseErr==nil{out["tracked_platform"]=string(platform)}
 if board!=nil{
  summaries:=[]map[string]interface{}{}
  for _,g:=range board.Platforms{
   valid,above,equal,below:=0,0,0,0
   exact,normalized:=false,false
   minMMR,maxMMR:=math.Inf(1),math.Inf(-1)
   for _,p:=range g.Players{
    if p.PlayerID==id{exact=true}
    pp,pa,pe:=rlapi.ParsePlayerID(string(p.PlayerID))
    if parseErr==nil&&pe==nil&&strings.EqualFold(string(pp),string(platform))&&strings.EqualFold(pa,account){normalized=true}
    if p.PlayerID==""||!validBoardMMR(p.MMR){continue}
    valid++
    minMMR=math.Min(minMMR,p.MMR);maxMMR=math.Max(maxMMR,p.MMR)
    if trackedSkillOK{switch{case p.MMR>trackedSkill.MMR:above++;case p.MMR<trackedSkill.MMR:below++;default:equal++}}
   }
   summary:=map[string]interface{}{"platform":g.Platform,"returned":len(g.Players),"valid":valid,"tracked_exact_id_found":exact,"tracked_normalized_id_found":normalized}
   if valid>0{summary["lowest_mmr"]=boardMMR(minMMR);summary["highest_mmr"]=boardMMR(maxMMR)}
   if trackedSkillOK{summary["above_tracked"]=above;summary["equal_tracked"]=equal;summary["below_tracked"]=below}
   summaries=append(summaries,summary)
  }
  out["platform_counts"]=summaries
 }
 if trackedSkillOK{out["tracked_mmr"]=boardMMR(trackedSkill.MMR)}
 out["status"]="probe complete"
 return out
}
func(a *App) serveRankProbe(w http.ResponseWriter,playlist int){
 if !rankProbeCache.TryLock(){writeJSON(w,http.StatusTooManyRequests,map[string]string{"error":"Rank probe already running"});return}
 defer rankProbeCache.Unlock()
 if result,ok:=rankProbeCache.entries[playlist];ok&&time.Now().Before(rankProbeCache.expires[playlist]){writeJSON(w,http.StatusOK,result);return}
 result:=a.runRankProbe(playlist)
 rankProbeCache.entries[playlist]=result;rankProbeCache.expires[playlist]=time.Now().Add(5*time.Minute)
 writeJSON(w,http.StatusOK,result)
}

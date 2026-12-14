package main

import (
 "context"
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
 MMR int `json:"mmr"`
 Tracked bool `json:"tracked"`
}
type boardGroup struct {
 Platform string `json:"platform"`
 Players []boardPlayer `json:"players"`
 Global bool `json:"global"`
}
type boardResult struct {
 Playlist int `json:"playlist"`
 Groups []boardGroup `json:"groups"`
 Tracked *boardPlayer `json:"tracked,omitempty"`
 CombinedPosition int `json:"combined_position,omitempty"`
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
func boardMMR(v float64) int { return int(math.Round(v*20+100)) }
func validBoardMMR(v float64) bool { return !math.IsNaN(v)&&!math.IsInf(v,0)&&v*20+100>=0&&v*20+100<=10000 }
func (a *App) fetchLeaderboard(playlist int) (boardResult,error) {
 a.mu.Lock()
 defer a.mu.Unlock()
 if err:=a.ensureAuthLocked();err!=nil{return boardResult{},err}
 ctx,cancel:=context.WithTimeout(context.Background(),20*time.Second)
 defer cancel()
 id:=rlapi.PlayerID(rankPlayerID)
 b,err:=a.rpc.GetSkillLeaderboard(ctx,rlapi.PlaylistID(playlist),false)
 if err!=nil{return boardResult{},err}
 out:=boardResult{Playlist:playlist,Groups:[]boardGroup{},FetchedAt:time.Now().UTC()}
 // The documented Value field is not an ordinal rank. Never use it as one.
 // Sort the actual returned scores, retaining full precision before rounding.
 combined:=map[rlapi.PlayerID]rlapi.LeaderboardPlayer{}
 hasGlobal:=false
 for _,group:=range b.Platforms {
  g:=boardGroup{Platform:group.Platform,Global:boardGlobal(group.Platform),Players:[]boardPlayer{}}
  players:=append([]rlapi.LeaderboardPlayer(nil),group.Players...)
  sort.SliceStable(players,func(i,j int)bool{return players[i].MMR>players[j].MMR})
  position:=0
  for _,p:=range players {
   if !validBoardMMR(p.MMR)||p.PlayerID==""{continue}
   position++
   row:=boardPlayer{Position:position,Name:p.PlayerName,MMR:boardMMR(p.MMR),Tracked:p.PlayerID==id}
   if row.Tracked&&(out.Tracked==nil||g.Global){copy:=row;if !g.Global{copy.Position=0};out.Tracked=&copy}
   if position<=25||row.Tracked{g.Players=append(g.Players,row)}
   if old,ok:=combined[p.PlayerID];!ok||p.MMR>old.MMR{combined[p.PlayerID]=p}
  }
  if len(g.Players)>0{out.Groups=append(out.Groups,g);hasGlobal=hasGlobal||g.Global}
 }
 if len(out.Groups)==0{return boardResult{},fmt.Errorf("empty leaderboard response")}
 if !hasGlobal {
  players:=make([]rlapi.LeaderboardPlayer,0,len(combined))
  for _,p:=range combined{players=append(players,p)}
  sort.Slice(players,func(i,j int)bool{if players[i].MMR==players[j].MMR{return players[i].PlayerID<players[j].PlayerID};return players[i].MMR>players[j].MMR})
  g:=boardGroup{Platform:"Combined returned players",Players:[]boardPlayer{}}
  for i,p:=range players{
   row:=boardPlayer{Position:i+1,Name:p.PlayerName,MMR:boardMMR(p.MMR),Tracked:p.PlayerID==id}
   if row.Tracked{out.CombinedPosition=i+1}
   if i<25||row.Tracked{g.Players=append(g.Players,row)}
  }
  out.Groups=append([]boardGroup{g},out.Groups...)
 }
 if rankPlayerID!=""&&out.Tracked==nil{
  if value,e:=a.rpc.GetSkillLeaderboardValueForUser(ctx,rlapi.PlaylistID(playlist),id);e==nil&&value.HasSkill&&value.LeaderboardID==b.LeaderboardID&&validBoardMMR(value.MMR){
   out.Tracked=&boardPlayer{Name:"Tracked player",MMR:boardMMR(value.MMR),Tracked:true}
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
 leaderboardCache.Lock()
 defer leaderboardCache.Unlock()
 previous,ok:=leaderboardCache.values[playlist]
 if ok && time.Since(previous.FetchedAt)<2*time.Minute {writeJSON(w,http.StatusOK,previous);return}
 if time.Now().After(leaderboardCache.retry[playlist]) {
  fresh,e:=a.fetchLeaderboard(playlist)
  if e==nil {leaderboardCache.values[playlist]=fresh;writeJSON(w,http.StatusOK,fresh);return}
  leaderboardCache.retry[playlist]=time.Now().Add(30*time.Second)
 }
 if ok {previous.Stale=true;writeJSON(w,http.StatusOK,previous);return}
 writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Live leaderboard unavailable"})
}

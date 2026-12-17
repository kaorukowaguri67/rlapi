package main

import (
 "context"
 "encoding/json"
 "log"
 "math"
 "net/http"
 "os"
 "strconv"
 "time"
)

// All callers serialize writes in the local process. The existing atomic D1
// writer remains responsible for rejecting older observations across instances.
func (a *App) collectMMRSnapshot(ctx context.Context, after int64)([]byte,string){
 snapshot,stale,err:=a.sharedStats(ctx)
 if err!=nil||stale||snapshot==nil||snapshot.fetchedAt.After(time.Now())||time.Since(snapshot.fetchedAt)>90*time.Second{return nil,"fresh_stats_unavailable"}
 if snapshot.fetchedAt.Unix()<=after{return nil,"snapshot_not_newer"}
	records := make([]map[string]interface{},0,3)
	season := currentSeason(snapshot.fetchedAt)
	for _, skill := range snapshot.skills {
	 if skill.Playlist != 10 && skill.Playlist != 11 && skill.Playlist != 13 { continue }
	 mmr := math.Round(skill.MMR*20+100)
	 if skill.Tier<0 || skill.Tier>22 || math.IsNaN(mmr) || math.IsInf(mmr,0) || mmr<0 || mmr>10000 { continue }
	 records=append(records,map[string]interface{}{
		"playlist_id":skill.Playlist, "mmr":int(mmr), "raw_mmr":skill.MMR,
		"tier":skill.Tier, "division":skill.Division, "matches_played":skill.MatchesPlayed,
		"win_streak":skill.WinStreak, "placement_matches":skill.PlacementMatchesPlayed,
		"season":season, "mu":skill.Mu, "sigma":skill.Sigma,
		"reward_level":snapshot.rewards.SeasonLevel, "reward_wins":snapshot.rewards.SeasonLevelWins,
	 })
	}

 if len(records)!=3{return nil,"incomplete_competitive_records"}
 data,err:=historyBridge(http.MethodPost,map[string]interface{}{"player_id":rankPlayerID,"records":records,"observed_at":snapshot.fetchedAt.Unix()})
 if err!=nil{return nil,"history_write_failed"}
 var ack struct{Success bool;Confirmed int;Changed *int}
 if json.Unmarshal(data,&ack)!=nil||!ack.Success||ack.Confirmed!=3||ack.Changed==nil||*ack.Changed<0||*ack.Changed>3{return nil,"history_unconfirmed"}
 return data,"ok"
}

type mmrLatestRow struct{
 Playlist int `json:"playlist_id"`
 Observed int64 `json:"observed_at"`
 Confirmed *int64 `json:"last_confirmed_at"`
}
type mmrLatestPage struct{
 Success bool `json:"success"`
 Revision *int64 `json:"revision"`
 Unchanged bool `json:"unchanged"`
 Latest []mmrLatestRow `json:"latest"`
}

// A complete, valid latest-row receipt is required before fallback can write.
// A new row with no later confirmation is itself evidence of its observation.
func mmrFallbackNeeded(rows []mmrLatestRow,now int64)(needed bool,after int64,valid bool){
 if len(rows)!=3{return false,0,false}
 seen:=map[int]bool{}
 for _,r:=range rows{
  if (r.Playlist!=10&&r.Playlist!=11&&r.Playlist!=13)||seen[r.Playlist]||r.Observed<=0||r.Observed>now{return false,0,false}
  seen[r.Playlist]=true
  at:=r.Observed
  if r.Confirmed!=nil{
   if *r.Confirmed<r.Observed||*r.Confirmed>now{return false,0,false}
   at=*r.Confirmed
  }
  if at>after{after=at}
  if now-at>=240{needed=true}
 }
 return needed,after,true
}

// Ask for the existing revision receipt. If history advanced, take at most one
// additional request to obtain the new latest-row summary, not a full scan.
func readMMRLatest(revision *int64,read func(string)([]byte,error))([]mmrLatestRow,bool){
 for i:=0;i<2;i++{
  known:=*revision
  raw,err:=read(strconv.FormatInt(known,10))
  if err!=nil{return nil,false}
  var p mmrLatestPage
  if json.Unmarshal(raw,&p)!=nil||!p.Success||p.Revision==nil||*p.Revision<0{return nil,false}
  *revision=*p.Revision
  if p.Unchanged&&known==*p.Revision{return p.Latest,true}
  if known==*p.Revision{return nil,false}
 }
 return nil,false
}

func (a *App) maintainMMRHistory(){
 // Can be disabled without changing the existing Cloudflare schedule.
 if os.Getenv("MMR_FALLBACK_DISABLED")=="1"||rankPlayerID==""||os.Getenv("AUTH_BRIDGE_SECRET")==""||os.Getenv("AUTH_BRIDGE_URL")==""{return}
 ticker:=time.NewTicker(2*time.Minute)
 defer ticker.Stop()
 var revision int64
 for range ticker.C{
  if !a.mmrCollectMu.TryLock(){continue}
  func(){
   defer a.mmrCollectMu.Unlock()
   rows,ok:=readMMRLatest(&revision,func(cursor string)([]byte,error){return historyBridge(http.MethodGet,cursor)})
   if !ok{log.Print("MMR fallback status=history_read_unconfirmed");return}
   needed,after,valid:=mmrFallbackNeeded(rows,time.Now().Unix())
   if !valid{log.Print("MMR fallback status=invalid_latest_receipt");return}
   if !needed{return}
   ctx,cancel:=context.WithTimeout(context.Background(),35*time.Second)
   defer cancel()
   _,status:=a.collectMMRSnapshot(ctx,after)
   log.Printf("MMR collector source=fallback status=%s",status)
  }()
 }
}

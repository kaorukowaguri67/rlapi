package main

import (
 "fmt"
 "math"
 "net/http"
 "strconv"
 "strings"
 "sync"
 "time"
)

// Percentages published directly by Psyonix via the r/RocketLeague moderators.
// All values are percentages (not counts); the source tables are rounded.
// Season 24 Rocket Rundown publishes eight rank groups, not 22 individual tiers.
var modelHistorical = map[int]map[int][22]float64{
21: {10: {0.916,1.045,2.026,4.637,7.384,10.938,12.912,14.531,15.485,13.428,8.276,4.242,2.181,1.083,0.486,0.239,0.105,0.048,0.023,0.008,0.004,0.003},
11: {1.746,1.595,2.618,4.127,5.896,7.685,9.444,9.993,9.671,9.306,7.618,6.196,7.002,5.117,3.708,4.02,2.045,1.116,0.728,0.26,0.074,0.033},
13: {0.599,0.787,1.682,3.482,6.436,10.057,13.185,13.588,11.93,9.845,7.525,5.989,5.643,3.617,2.383,1.924,0.773,0.338,0.159,0.045,0.01,0.001},},
22: {10: {1.792,1.506,2.584,4.393,6.718,9.454,12.843,14.975,15.696,13.554,8.026,4.196,2.244,1.069,0.504,0.251,0.108,0.048,0.024,0.01,0.004,0.003},
11: {2.28,1.841,2.846,4.287,5.898,7.525,9.108,9.523,9.23,8.929,7.37,6.114,7.071,5.22,3.883,4.264,2.196,1.214,0.793,0.29,0.082,0.038},
13: {0.765,0.892,1.773,3.457,6.193,9.698,12.798,13.447,11.835,9.854,7.849,5.926,5.814,3.845,2.413,2.025,0.823,0.362,0.171,0.05,0.011,0.001},},
23: {10: {2.451,1.708,2.692,4.357,6.501,9.19,12.739,15.011,15.907,13.506,7.763,4.034,2.155,1.031,0.494,0.255,0.11,0.051,0.026,0.011,0.004,0.005},
11: {2.601,1.971,2.942,4.326,5.861,7.415,8.925,9.33,9.087,8.734,7.208,6.051,7.008,5.232,3.953,4.396,2.311,1.292,0.869,0.331,0.101,0.054},
13: {0.885,0.965,1.81,3.419,6.011,9.423,12.69,13.485,11.905,9.935,7.879,5.935,5.848,3.853,2.426,2.061,0.844,0.374,0.182,0.053,0.013,0.003},},
}
var modelSources=map[int]string{
21: "https://www.reddit.com/r/RocketLeague/comments/1u46muj/season_21_rank_distribution/",
22: "https://www.reddit.com/r/RocketLeague/comments/1u46v1d/season_22_rank_distribution/",
23: "https://www.reddit.com/r/RocketLeague/comments/1wuki2f/season_23_rank_distribution/",
}
// Rocket Rundown S24-labeled grouped percentages, checked 2026-12-17.
// Quarantined: published figures repeat the previous Rundown display.
// Do not use as a new season baseline until independent source confirmation.
// Doubles is directly visible in the official source; Solo Duel and Standard
// are transcribed in the linked esports.gg report. The two censored SSL
// values (<0.01%) are represented by 0.005 only in the estimated model.
var modelGrouped24=map[int][8]float64{
 10:{5.87,20.56,43.52,25.78,3.82,.41,.04,.005},
 11:{6.96,17.71,27.86,22.42,16.18,7.67,1.16,.04},
 13:{3.43,19.34,38.08,23.63,12.07,3.21,.23,.005},
}
const rankModelVersion="historical-validated-v4"
const grouped24Confirmed=false
func calibrateGrouped24(playlist int, shape [22]float64)([22]float64,error){
 groups,ok:=modelGrouped24[playlist]
 if !ok{return shape,fmt.Errorf("Missing grouped baseline")}
 for g,mass:=range groups{
  start,end:=g*3,g*3+3
  if g==7{start,end=21,22}
  total:=0.0
  for i:=start;i<end;i++{total+=shape[i]}
  if total<=0{return shape,fmt.Errorf("Missing historical within-group shape")}
  for i:=start;i<end;i++{shape[i]=mass*shape[i]/total}
 }
 return modelNormalize(shape)
}
type rankModelRow struct {
 Tier int `json:"tier"`
 Percent float64 `json:"percent"`
 TopPercent float64 `json:"top_percent"`
 HistoricalTopLow float64 `json:"historical_top_low"`
 HistoricalTopHigh float64 `json:"historical_top_high"`
}
type rankModelResult struct {
 Model string `json:"model"`
 Season int `json:"season"`
 Playlist int `json:"playlist_id"`
 Estimated bool `json:"estimated"`
 HistoricalEstimate bool `json:"historical_estimate"`
 SeasonVerified bool `json:"season_verified"`
 PlaylistVerified bool `json:"playlist_verified"`
 CollectionMethod string `json:"collection_method"`
 Source string `json:"source"`
 SourceURLs []string `json:"source_urls"`
 BaselineSeasons []int `json:"baseline_seasons"`
 Weights []float64 `json:"weights"`
 Strategy string `json:"strategy"`
 Confidence string `json:"confidence"`
 GroupedBaselineSeason int `json:"grouped_baseline_season,omitempty"`
 LiveCalibration bool `json:"live_calibration"`
 LiveCalibrationReason string `json:"live_calibration_reason"`
 FetchedAt int64 `json:"fetched_at"`
 BacktestMAE float64 `json:"backtest_mae_pp"`
 BacktestLatestMAE float64 `json:"backtest_latest_mae_pp"`
 BacktestSeason int `json:"backtest_season"`
 Ranks []rankModelRow `json:"ranks"`
}
func modelNormalize(a [22]float64)([22]float64,error){
 sum:=0.0
 for _,p:=range a{if p<0||math.IsNaN(p)||math.IsInf(p,0){return a,fmt.Errorf("Invalid probability")};sum+=p}
 if sum<=0{return a,fmt.Errorf("Empty distribution")}
 for i:=range a{a[i]=100*a[i]/sum};return a,nil
}
func modelBlend(playlist int,seasons []int)([22]float64,error){
 var out [22]float64
 for i,s:=range seasons{
  a,ok:=modelHistorical[s][playlist];if !ok{return out,fmt.Errorf("Missing historical playlist")}
  a,e:=modelNormalize(a);if e!=nil{return out,e}
  for j,p:=range a{out[j]+=float64(i+1)*p}
 }
 return modelNormalize(out)
}
func modelMAE(a,b [22]float64)float64{
 n:=0.0;for i:=range a{n+=math.Abs(a[i]-b[i])};return n/22
}
func buildRankModel(playlist,season,active int,now time.Time)(rankModelResult,error){
 d:=rankModelResult{Model:rankModelVersion,Playlist:playlist,Season:season,FetchedAt:now.Unix(),Ranks:make([]rankModelRow,22),LiveCalibrationReason:"No representative current-season sample; S24-labeled Rundown figures await confirmation"}
 if playlist!=10&&playlist!=11&&playlist!=13{return d,fmt.Errorf("Choose ranked playlist")}
 var a [22]float64
 if exact,ok:=modelHistorical[season][playlist];ok{
  // Preserve the published percentages to their original precision. Normalize
  // only for the cumulative statistic, since the printed source rounds tiers.
  a=exact;d.Source="Psyonix";d.SourceURLs=[]string{modelSources[season]};d.BaselineSeasons=[]int{season};d.Weights=[]float64{1};d.Confidence="official historical";d.Strategy="published table";d.SeasonVerified=true;d.PlaylistVerified=true;d.CollectionMethod="official-historical"
 }else{
  // Allow the known S24 gap as a retrospective estimate and the active season
  // as a baseline-only estimate. Do not fill unknown older/future seasons.
  if season<=23||active<season||(season!=24&&season!=active){return d,fmt.Errorf("No distribution for this season")}
  d.HistoricalEstimate=season<active
  d.Estimated=true;d.Source="Kaoruko historical model";d.Confidence="low";d.CollectionMethod="historical-model";d.BaselineSeasons=[]int{21,22,23};d.Weights=[]float64{1.0/6,2.0/6,3.0/6}
  for _,s:=range d.BaselineSeasons{d.SourceURLs=append(d.SourceURLs,modelSources[s])}
  var e error;a,e=modelBlend(playlist,d.BaselineSeasons);if e!=nil{return d,e}
 }
 // Hold out Season 23 entirely; compare a 21/22 weighted forecast to the
 // single latest-season baseline. These are end-of-season errors only.
 pred,e:=modelBlend(playlist,[]int{21,22});if e!=nil{return d,e}
 actual,e:=modelNormalize(modelHistorical[23][playlist]);if e!=nil{return d,e}
 latest,e:=modelNormalize(modelHistorical[22][playlist]);if e!=nil{return d,e}
 d.BacktestSeason=23;d.BacktestMAE=modelMAE(pred,actual);d.BacktestLatestMAE=modelMAE(latest,actual)
 if d.Estimated{
  d.Strategy="recency-weighted S21–23"
  // This single holdout is used for model selection, not an independent
  // validation of current-season accuracy. Retain all three seasons for the
  // descriptive historical range even when the most recent baseline wins.
  if d.BacktestLatestMAE<d.BacktestMAE{
   d.Strategy="latest official season (S23)"
   d.Weights=[]float64{0,0,1}
   a,e=modelNormalize(modelHistorical[23][playlist]);if e!=nil{return d,e}
  }
 }
 if d.Estimated&&grouped24Confirmed{
  // Group totals are newer evidence; the split within each rank still comes
  // from the historical shape. This is not current-season calibration.
  a,e=calibrateGrouped24(playlist,a);if e!=nil{return d,e}
  d.GroupedBaselineSeason=24
  d.Strategy+="; S24 grouped calibration"
  d.SourceURLs=append(d.SourceURLs,"https://www.rocketleague.com/rundown","https://esports.gg/news/rocket-league/rocket-league-ranking-system/")
 }
 norm,e:=modelNormalize(a);if e!=nil{return d,e}
 historicalTails:=make([][22]float64,0,3)
 for _,s:=range d.BaselineSeasons{
  v,e:=modelNormalize(modelHistorical[s][playlist]);if e!=nil{return d,e}
  tail:=0.0;for i:=21;i>=0;i--{tail+=v[i];v[i]=math.Min(100,tail)};historicalTails=append(historicalTails,v)
 }
 cumulative:=0.0
 for i:=21;i>=0;i--{
  cumulative+=norm[i];lo,hi:=100.0,0.0
  for _,v:=range historicalTails{lo=math.Min(lo,v[i]);hi=math.Max(hi,v[i])}
  if d.Estimated{lo=math.Min(lo,cumulative);hi=math.Max(hi,cumulative)}
  d.Ranks[i]=rankModelRow{Tier:i+1,Percent:a[i],TopPercent:math.Min(100,cumulative),HistoricalTopLow:lo,HistoricalTopHigh:hi}
 }
 return d,nil
}
// The model is deterministic: refresh the daily calculation without pretending
// to have new population observations. Rebuild immediately on season rollover.
var rankModelCache=struct{
 sync.Mutex
 day string
 active int
 values map[[2]int]rankModelResult
}{values:make(map[[2]int]rankModelResult)}
func cachedRankModel(playlist,season,active int,now time.Time)(rankModelResult,error){
 rankModelCache.Lock();defer rankModelCache.Unlock()
 day:=now.UTC().Format("2006-01-02")
 if rankModelCache.day!=day||rankModelCache.active!=active{rankModelCache.day=day;rankModelCache.active=active;rankModelCache.values=make(map[[2]int]rankModelResult)}
 key:=[2]int{playlist,season};if d,ok:=rankModelCache.values[key];ok{return d,nil}
 d,e:=buildRankModel(playlist,season,active,now);if e==nil{rankModelCache.values[key]=d};return d,e
}
func rankModelHandler(w http.ResponseWriter,r *http.Request){
 w.Header().Set("Cache-Control","no-store")
 playlist,ok:=rankingPlaylist(r);if !ok{writeJSON(w,400,map[string]string{"error":"Choose playlist"});return}
 now:=time.Now().UTC()
 active,_:=strconv.Atoi(strings.TrimPrefix(currentSeason(now),"Season "))
 raw:=r.URL.Query().Get("season");season:=active
 if raw!=""{var e error;season,e=strconv.Atoi(raw);if e!=nil||season<1||season>999{writeJSON(w,400,map[string]string{"error":"Invalid season"});return}}
 if season==0{writeJSON(w,503,map[string]string{"error":"Current season unavailable"});return}
 d,e:=cachedRankModel(playlist,season,active,now);if e!=nil{writeJSON(w,200,map[string]interface{}{"status":"unavailable","data":nil,"reason":e.Error()});return}
 status:="official";if d.Estimated{status="estimated"}
 writeJSON(w,200,map[string]interface{}{"status":status,"data":d})
}

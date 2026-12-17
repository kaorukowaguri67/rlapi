package main
import("math";"testing";"time")
func TestRankModelAllPlaylists(t *testing.T){
 for _,id:=range []int{10,11,13}{
  d,e:=buildRankModel(id,25,25,time.Unix(1800000000,0));if e!=nil||!d.Estimated||d.SeasonVerified||d.PlaylistVerified||d.LiveCalibration||len(d.Ranks)!=22{t.Fatalf("invalid forecast %d: %v",id,e)}
  sum:=0.0;prev:=101.0
  for i,r:=range d.Ranks{sum+=r.Percent;if r.Tier!=i+1||r.Percent<0||r.TopPercent>prev||r.HistoricalTopLow>r.HistoricalTopHigh{t.Fatal("invalid rank row")};prev=r.TopPercent}
  if math.Abs(sum-100)>1e-8||math.Abs(d.Ranks[0].TopPercent-100)>1e-8{t.Fatal("not normalized")}
  if d.BacktestLatestMAE<d.BacktestMAE&&(d.Weights[2]!=1||d.Weights[0]!=0||d.Weights[1]!=0){t.Fatal("did not select better historical baseline")}
 }
}
func TestRankModelHistoricalAndScope(t *testing.T){
 d,e:=buildRankModel(11,23,25,time.Now());if e!=nil||d.Estimated||!d.SeasonVerified||!d.PlaylistVerified||d.Ranks[18].Percent!=.869{t.Fatal("historical table misrepresented")}
 gap,e:=buildRankModel(11,24,25,time.Now());if e!=nil||!gap.Estimated||!gap.HistoricalEstimate||gap.SeasonVerified||gap.LiveCalibration{t.Fatal("historical estimate mislabeled")}
 if _,e=buildRankModel(11,20,25,time.Now());e==nil{t.Fatal("unknown older season accepted")}
 if _,e=buildRankModel(11,26,25,time.Now());e==nil{t.Fatal("future season accepted")}
 if _,e=buildRankModel(99,25,25,time.Now());e==nil{t.Fatal("invalid playlist accepted")}
}
func TestRankModelBacktest(t *testing.T){
 d,e:=buildRankModel(11,25,25,time.Now());if e!=nil||d.BacktestSeason!=23||d.BacktestMAE<=0||d.BacktestLatestMAE<=0{t.Fatal("missing holdout test")}
}

func TestRankModelGroupedCalibrationQuarantined(t *testing.T){
 for _,id:=range []int{10,11,13}{
  for _,season:=range []int{24,25}{
   d,e:=buildRankModel(id,season,25,time.Now())
   if e!=nil||!d.Estimated||d.LiveCalibration||d.SeasonVerified||d.GroupedBaselineSeason!=0{t.Fatalf("unconfirmed grouped source used: %d/%d %v",id,season,e)}
  }
  shape,e:=modelNormalize(modelHistorical[23][id]);if e!=nil{t.Fatal(e)}
  calibrated,e:=calibrateGrouped24(id,shape);if e!=nil{t.Fatal(e)}
  grouped:=modelGrouped24[id];total:=0.0
  for _,v:=range grouped{total+=v}
  for g,want:=range grouped{
   start,end:=g*3,g*3+3
   if g==7{start,end=21,22}
   actual:=0.0
   for i:=start;i<end;i++{actual+=calibrated[i]}
   if math.Abs(actual-100*want/total)>1e-8{t.Fatalf("group %d: got %f want %f",g,actual,100*want/total)}
  }
  exact,e:=buildRankModel(id,23,25,time.Now())
  if e!=nil||exact.Estimated||exact.GroupedBaselineSeason!=0{t.Fatal("official full-tier table was modified")}
 }
}

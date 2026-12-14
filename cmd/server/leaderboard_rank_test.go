package main

import (
 "math"
 "testing"
 "github.com/dank/rlapi"
)

func TestRankBoardPlayers(t *testing.T) {
 input:=[]rlapi.LeaderboardPlayer{
  {PlayerID:"Epic|ABC|0",MMR:80.001},
  {PlayerID:"Epic|abc|0",MMR:81},
  {PlayerID:"Steam|123|0",MMR:80.009},
  {PlayerID:"XboxOne|123|0",MMR:80.009},
  {PlayerID:"PS4|xyz|0",MMR:79},
  {PlayerID:"malformed",MMR:99},
  {PlayerID:"Epic|bad|0",MMR:math.NaN()},
 }
 got,duplicates,conflicts:=rankBoardPlayers(input)
 if len(got)!=4||duplicates!=1||conflicts!=1{t.Fatalf("wrong counts: %v %d %d",got,duplicates,conflicts)}
 want:=[]rlapi.PlayerID{"Steam|123|0","XboxOne|123|0","Epic|ABC|0","PS4|xyz|0"}
 for i,p:=range got{if p.PlayerID!=want[i]{t.Fatalf("position %d: %s != %s",i,p.PlayerID,want[i])}}
 if boardMMR(got[0].MMR)!=boardMMR(got[2].MMR){t.Fatal("fixture should round to same display MMR")}
 if boardAccountKey("Epic|ABC|0")!=boardAccountKey("epic|abc|0"){t.Fatal("Epic identity not normalized")}
 if boardAccountKey("Steam|123|0")==boardAccountKey("XboxOne|123|0"){t.Fatal("merged unrelated platform accounts")}
}

package main

import (
 "encoding/json"
 "testing"
)
func TestBallchasingPublicMatch(t *testing.T){
 r:=bcReplay{Playlist:"ranked-doubles",Season:25,SeasonType:"free2play",Visibility:"public"}
 if !bcPublicMatch(r,11,25)||bcPublicMatch(r,13,25)||bcPublicMatch(r,11,24){t.Fatal("wrong playlist or season accepted")}
 r.Visibility="private";if bcPublicMatch(r,11,25){t.Fatal("private replay accepted")}
}
func TestBallchasingInspect(t *testing.T){
 var r bcReplay
 if e:=json.Unmarshal([]byte(`{"blue":{"players":[{"id":{"platform":"steam","id":"abc"},"rank":{"tier":17,"secret":"never output"}},{"id":{"platform":"steam","id":"abc"},"mmr":1234},{"id":{"platform":"steam","id":"def"},"rank":null},{"id":{"platform":"bot","id":"x"},"rank":20}]}}`),&r);e!=nil{t.Fatal(e)}
 p,k,f,s:=map[string]bool{},map[string]bool{},map[string]bool{},map[string]bool{}
 o,ranks,mmrs:=bcInspect(r,p,k,f,s)
 if o!=3||ranks!=1||mmrs!=1||len(p)!=2||len(k)!=1||!s["rank:object(tier)"]{t.Fatalf("unexpected counts: %d %d %d %d %d",o,ranks,mmrs,len(p),len(k))}
}

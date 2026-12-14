package main

import (
 "testing"
 "time"
)

func TestLeaderboardGlobalScope(t *testing.T) {
 for _,p:=range []string{"Global","All","Crossplay","AllPlatforms","All platforms"} {
  if !boardGlobal(p) {t.Errorf("expected global scope: %q",p)}
 }
 for _,p:=range []string{"Steam","Epic","Xbox","PlayStation",""} {
  if boardGlobal(p) {t.Errorf("unverified global scope: %q",p)}
 }
}
func TestLeaderboardMMRScale(t *testing.T) {
 if got:=boardMMR(85.7);got!=1814 {t.Fatalf("MMR: got %d",got)}
}
func TestOfficialSeasonLiveAnnouncement(t *testing.T) {
 now:=time.Date(2026,12,14,19,44,0,0,time.UTC)
 if !confirmedSeasonLaunch("<p>The Season 25 Rocket Pass has arrived.</p>",25,now) {t.Fatal("official live announcement should confirm season")}
 if confirmedSeasonLaunch("<p>Season 25 launches December 15, 2026</p>",25,now) {t.Fatal("future announcement should not confirm season")}
 if confirmedSeasonLaunch("<p>Season 24 is now live</p>",25,now) {t.Fatal("different season must not confirm season")}
}

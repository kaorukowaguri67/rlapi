package main

import (
 "testing"
 "context"
 "errors"
 "net/http"
 "net/http/httptest"
 "fmt"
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

func TestSeasonDiscoveryWithStaleHomepage(t *testing.T) {
 now:=time.Date(2026,12,14,20,0,0,0,time.UTC)
 calls:=map[string]int{}
 page:=func(url string)(string,error){
  calls[url]++
  switch url {
  case officialSeasonURL:return "<h3>Season 24</h3>",nil
  case confirmedSeason25URL:return "<p>The Season 25 Rocket Pass has arrived.</p>",nil
  case officialNewsURL,officialPatchURL:return "<a href='/news/rocket-league-season-24'>Old</a>",nil
  }
  return "",fmt.Errorf("unexpected URL")
 }
 got,err:=detectSeasonFromPages(now,page)
 if err!=nil||got!=25||calls[confirmedSeason25URL]!=1{t.Fatalf("season=%d err=%v direct checks=%d",got,err,calls[confirmedSeason25URL])}
}
func TestSeasonDiscoveryAfterFallbackExpiry(t *testing.T) {
 now:=time.Date(2027,3,19,12,0,0,0,time.UTC)
 page:=func(url string)(string,error){
  switch url {
  case officialSeasonURL:return "<h3>Season 25</h3>",nil
  case officialNewsURL:return "<a href='/news/rocket-league-season-25-celebrates-the-legends'>Old</a>",nil
  default:return "",fmt.Errorf("not available")
  }
 }
 if n,err:=detectSeasonFromPages(now,page);err==nil{t.Fatalf("expired known season accepted: %d",n)}
}
func TestSeasonDiscoveryConfirmsNewSeason(t *testing.T) {
 now:=time.Date(2027,3,19,12,0,0,0,time.UTC)
 page:=func(url string)(string,error){
  switch url {
  case officialSeasonURL:return "<h3>Season 26</h3>",nil
  case officialNewsURL:return "<a href='/news/rocket-league-season-26-live'>New season</a>",nil
  case "https://www.rocketleague.com/news/rocket-league-season-26-live":return "<h2>Season 26 Live</h2>",nil
  default:return "",fmt.Errorf("not available")
  }
 }
 if n,err:=detectSeasonFromPages(now,page);err!=nil||n!=26{t.Fatalf("season=%d err=%v",n,err)}
}

func TestRankingBridgeRefusesRedirect(t *testing.T) {
 target:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  t.Error("authenticated ranking request followed redirect")
  w.Write([]byte("{}"))
 }))
 defer target.Close()
 source:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  if r.Header.Get("Authorization")!="Bearer test-secret"{t.Error("missing test authorization")}
  http.Redirect(w,r,target.URL,http.StatusTemporaryRedirect)
 }))
 defer source.Close()
 t.Setenv("AUTH_BRIDGE_URL",source.URL)
 t.Setenv("AUTH_BRIDGE_SECRET","test-secret")
 if _,err:=rankingBridge(context.Background(),http.MethodPost,"/internal/ranking-snapshot",map[string]int{"playlist":11});err==nil{
  t.Fatal("redirect response accepted as successful")
 }
}

func TestLeaderboardCanceledBeforeAuthentication(t *testing.T) {
 ctx,cancel:=context.WithCancel(context.Background())
 cancel()
 var app App
 if _,err:=app.fetchLeaderboardContext(ctx,11);!errors.Is(err,context.Canceled){
  t.Fatalf("expected cancellation, got %v",err)
 }
}

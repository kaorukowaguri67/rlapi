package main

import (
 "context"
 "testing"
 "time"

 "github.com/dank/rlapi"
)

func TestDuplicateLoginCooldown(t *testing.T){
 a:=&App{}
 for _,delay:=range []time.Duration{10*time.Second,15*time.Second,30*time.Second,60*time.Second,60*time.Second}{
  before:=time.Now()
  _=a.authFailureLocked("PsyNet",rlapi.ErrDuplicateLogin)
  after:=time.Now()
  if a.authRetry.Before(before.Add(delay))||a.authRetry.After(after.Add(delay)){t.Fatalf("expected cooldown %s; got %s",delay,a.authRetry.Sub(before))}
  if a.authState!="recovering"{t.Fatal("expected recovering")}
 }
}

func TestShutdownDoesNotReconnect(t *testing.T){
 a:=&App{}
 a.stopping.Store(true)
 if err:=a.ensureAuthLocked();err==nil{t.Fatal("expected shutdown guard")}
 if err:=a.connectLocked();err==nil{t.Fatal("expected shutdown guard")}
}


func TestStatsRecoveryDelayIsBounded(t *testing.T) {
 cases:=[]struct{failures int; want time.Duration}{
  {0,15*time.Second},{1,15*time.Second},{2,30*time.Second},
  {3,60*time.Second},{10,60*time.Second},
 }
 for _,tc:=range cases {
  if got:=statsRecoveryDelay(tc.failures);got!=tc.want {
   t.Errorf("failures=%d: got %s, want %s",tc.failures,got,tc.want)
  }
 }
}

func TestDisconnectedStatsRetainsLastVerifiedSnapshotDuringCooldown(t *testing.T) {
 previous:=&statsSnapshot{fetchedAt:time.Now().Add(-time.Hour)}
 a:=&App{}
 a.stats.snapshot=previous
 a.stats.retryAt=time.Now().Add(time.Minute)
 a.stats.failures=3
 got,stale,err:=a.sharedStats(context.Background())
 if err!=nil||got!=previous||!stale {
  t.Fatalf("expected stale verified snapshot during retry cooldown: stale=%v err=%v",stale,err)
 }
 if a.stats.failures!=3 {
  t.Fatal("cached fallback must not change upstream failure count")
 }
}

func TestStatsRefreshFailurePreservesVerifiedSnapshotAndBacksOff(t *testing.T) {
 previousPlayerID := rankPlayerID
 rankPlayerID = "invalid-player-id"
 defer func() { rankPlayerID = previousPlayerID }()

 previous := &statsSnapshot{fetchedAt: time.Now().Add(-time.Hour)}
 a := &App{}
 a.stats.snapshot = previous

 got, stale, err := a.sharedStats(context.Background())
 if err != nil || got != previous || !stale {
  t.Fatalf("expected last verified stats after refresh failure: stale=%v err=%v", stale, err)
 }
 a.stats.mu.Lock()
 retryAt, failures := a.stats.retryAt, a.stats.failures
 a.stats.mu.Unlock()
 if failures != 1 || !retryAt.After(time.Now()) {
  t.Fatalf("expected first refresh failure to schedule a retry: failures=%d retry=%v", failures, retryAt)
 }
 got, stale, err = a.sharedStats(context.Background())
 if err != nil || got != previous || !stale {
  t.Fatalf("expected stale fallback during cooldown: stale=%v err=%v", stale, err)
 }
 a.stats.mu.Lock()
 defer a.stats.mu.Unlock()
 if a.stats.failures != failures || !a.stats.retryAt.Equal(retryAt) {
  t.Fatal("repeated requests during cooldown must not trigger additional refreshes")
 }
}

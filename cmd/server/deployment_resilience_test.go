package main

import (
 "errors"
 "sync/atomic"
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

// A failed refresh must never replace a verified snapshot; recovery must.
func TestStatsRecoveryPublishesFreshSnapshotAfterFailure(t *testing.T) {
 previous := &statsSnapshot{fetchedAt: time.Now().Add(-time.Hour)}
 fresh := &statsSnapshot{fetchedAt: time.Now().UTC()}
 a := &App{}
 a.stats.snapshot = previous
 attempts := 0
 fetch := func() (*statsSnapshot, error) {
  attempts++
  if attempts == 1 { return nil, context.DeadlineExceeded }
  return fresh, nil
 }

 got, stale, err := a.sharedStatsWithFetcher(context.Background(), fetch)
 if err != nil || got != previous || !stale {
  t.Fatalf("failure should retain stale snapshot: stale=%v err=%v", stale, err)
 }
 a.stats.mu.Lock()
 if a.stats.failures != 1 || !a.stats.retryAt.After(time.Now()) {
  a.stats.mu.Unlock()
  t.Fatal("failed refresh must schedule retry")
 }
 // Simulate the recovery deadline passing without waiting 15 seconds.
 a.stats.retryAt = time.Now().Add(-time.Second)
 a.stats.mu.Unlock()

 got, stale, err = a.sharedStatsWithFetcher(context.Background(), fetch)
 if err != nil || got != fresh || stale {
  t.Fatalf("recovered refresh must publish fresh snapshot: stale=%v err=%v", stale, err)
 }
 a.stats.mu.Lock()
 defer a.stats.mu.Unlock()
 if a.stats.snapshot != fresh || a.stats.failures != 0 || !a.stats.retryAt.IsZero() || a.stats.lastErr != nil {
  t.Fatal("successful refresh must reset failure state and publish verified snapshot")
 }
 if attempts != 2 { t.Fatalf("expected two upstream fetch attempts, got %d", attempts) }
}

 
// A cancelled request must not cancel the shared upstream refresh or prevent
// another request from receiving the newly verified snapshot.
func TestStatsRecoveryCancelledWaiterDoesNotAbortSharedRefresh(t *testing.T) {
 a := &App{}
 fresh := &statsSnapshot{fetchedAt: time.Now().UTC()}
 entered := make(chan struct{})
 release := make(chan struct{})
 var calls atomic.Int32
 fetch := func() (*statsSnapshot, error) {
  calls.Add(1)
  close(entered)
  <-release
  return fresh, nil
 }
 ctx, cancel := context.WithCancel(context.Background())
 result := make(chan error, 1)
 go func() {
  _, _, err := a.sharedStatsWithFetcher(ctx, fetch)
  result <- err
 }()
 select {
 case <-entered:
 case <-time.After(3 * time.Second):
  t.Fatal("upstream refresh did not begin")
 }
 cancel()
 select {
 case err := <-result:
  if !errors.Is(err, context.Canceled) { t.Fatalf("expected cancellation, got %v", err) }
 case <-time.After(3 * time.Second):
  t.Fatal("cancelled waiter did not return")
 }
 close(release)
 got, stale, err := a.sharedStatsWithFetcher(context.Background(), fetch)
 if err != nil || stale || got != fresh {
  t.Fatalf("shared refresh must publish fresh snapshot: stale=%v err=%v", stale, err)
 }
 if calls.Load() != 1 { t.Fatalf("expected one upstream refresh, got %d", calls.Load()) }
}

// Reconnecting to PsyNet must permit an immediate retry without discarding
// the last verified competitive snapshot or its diagnostic failure.
func TestPsyNetReconnectClearsStatsRetryWithoutLosingSnapshot(t *testing.T) {
 old := &statsSnapshot{fetchedAt: time.Now().Add(-time.Hour)}
 priorErr := errors.New("PsyNet temporarily unavailable")
 a := &App{}
 a.stats.snapshot = old
 a.stats.retryAt = time.Now().Add(time.Hour)
 a.stats.failures = 3
 a.stats.lastErr = priorErr
 a.clearStatsRetryAfterReconnect()
 if !a.stats.retryAt.IsZero() || a.stats.failures != 0 {
  t.Fatal("reconnect did not release statistics retry cooldown")
 }
 if a.stats.snapshot != old || a.stats.lastErr != priorErr {
  t.Fatal("reconnect discarded last verified snapshot or diagnostics")
 }
 fresh := &statsSnapshot{fetchedAt: time.Now()}
 calls := 0
 got, stale, err := a.sharedStatsWithFetcher(context.Background(), func() (*statsSnapshot, error) {
  calls++
  return fresh, nil
 })
 if err != nil || stale || got != fresh || calls != 1 {
  t.Fatalf("fresh stats not published after reconnect: calls=%d stale=%v err=%v", calls, stale, err)
 }
 if a.stats.lastErr != nil || a.stats.snapshot != fresh {
  t.Fatal("successful refresh did not replace stale snapshot and clear error")
 }
}

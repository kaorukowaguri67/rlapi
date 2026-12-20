package main

import (
 "context"
 rlapi "github.com/dank/rlapi"
 "encoding/json"
 "net/http"
 "net/http/httptest"
 "sync"
 "testing"
 "time"
)

type leaseFixture struct {
 mu sync.Mutex
 saved, account, active string
 commits, acquires int
 failCommit bool
 lostAck bool
}
func (f *leaseFixture) handler(w http.ResponseWriter,r *http.Request) {
 f.mu.Lock();defer f.mu.Unlock()
 if r.URL.Path!="/internal/auth-lease"||r.Header.Get("Authorization")!="Bearer fixture" {w.WriteHeader(401);return}
 var req map[string]string
 if json.NewDecoder(r.Body).Decode(&req)!=nil {w.WriteHeader(400);return}
 reply:=func(v interface{}){_ = json.NewEncoder(w).Encode(v)}
 switch req["action"] {
 case "acquire":
  f.acquires++
  if f.active!="" {w.WriteHeader(409);return}
  f.active="lease"
  reply(map[string]interface{}{"success":true,"lease":f.active,"refresh_token":f.saved,"account_id":f.account})
 case "commit":
  f.commits++
  if f.failCommit {w.WriteHeader(503);return}
  if f.active==""||req["lease"]!=f.active||req["previous"]!=f.saved||f.account!=""&&req["account_id"]!=f.account {w.WriteHeader(409);return}
  f.saved=req["refresh_token"]; f.account=req["account_id"]
  if f.lostAck {f.lostAck=false;w.WriteHeader(503);return}
  reply(map[string]bool{"success":true})
 case "release":
  if f.active==req["lease"] {f.active=""}
  reply(map[string]bool{"success":true})
 default: w.WriteHeader(400)
 }
}
func (f *leaseFixture) snapshot() (string,string,int) {
 f.mu.Lock();defer f.mu.Unlock()
 return f.saved,f.active,f.commits
}
func bridgeFixture(t *testing.T,f *leaseFixture) {
 t.Helper()
 server:=httptest.NewServer(http.HandlerFunc(f.handler))
 t.Cleanup(server.Close)
 t.Setenv("AUTH_BRIDGE_URL",server.URL+"/internal/auth")
 t.Setenv("AUTH_BRIDGE_SECRET","fixture")
}
func TestRotationUsesAuthoritativeCredentialAndOwner(t *testing.T) {
 f:=&leaseFixture{saved:"fresh",account:"owner"};bridgeFixture(t,f)
 a:=App{refreshToken:"old"}
 if err:=a.acquireRotationLocked();err!=nil {t.Fatal(err)}
 if a.refreshToken!="fresh"||a.accountID!="owner"||a.rotationLease=="" {t.Fatal("did not read authoritative credential and owner")}
 a.releaseRotationLocked()
 a.accountID="wrong"
 if err:=a.acquireRotationLocked();err==nil||a.rotationLease!="" {t.Fatal("accepted mismatch")}
}
func TestPendingRotationRetainsNewTokenAndRecoversLostCommitAcknowledgment(t *testing.T) {
 f:=&leaseFixture{saved:"old",account:"owner",lostAck:true};bridgeFixture(t,f)
 a:=App{refreshToken:"new",pendingPrevious:"old",accountID:"owner",persistPending:true}
 a.persistLocked()
 saved,_,commits:=f.snapshot()
 if !a.persistPending||a.refreshToken!="new"||saved!="new"||commits!=1 {t.Fatal("lost acknowledgment not retained")}
 a.persistRetry=time.Time{}
 a.persistLocked()
 _,_,commits=f.snapshot()
 if a.persistPending||commits!=1||a.bridgeStatus!="saved" {t.Fatal("already committed credential not reconciled")}
}
func TestPendingRotationNeverOverwritesWinningCredential(t *testing.T) {
 f:=&leaseFixture{saved:"winner",account:"owner"};bridgeFixture(t,f)
 a:=App{refreshToken:"pending",pendingPrevious:"old",accountID:"owner",persistPending:true,accessToken:"working"}
 a.persistLocked()
 saved,_,commits:=f.snapshot()
 if commits!=0||saved!="winner"||a.refreshToken!="winner"||a.persistPending||a.accessToken!="working" {t.Fatal("did not preserve winning credential")}
}
func TestPendingRotationRetriesWithoutDiscardingOnStorageFailure(t *testing.T) {
 f:=&leaseFixture{saved:"old",account:"owner",failCommit:true};bridgeFixture(t,f)
 a:=App{refreshToken:"pending",pendingPrevious:"old",accountID:"owner",persistPending:true}
 a.persistLocked()
 saved,active,_:=f.snapshot()
 if !a.persistPending||a.refreshToken!="pending"||saved!="old"||active!="" {t.Fatal("failed write not kept safely")}
 f.mu.Lock();f.failCommit=false;f.mu.Unlock();a.persistRetry=time.Time{}
 a.persistLocked()
 saved,_,_=f.snapshot()
 if a.persistPending||saved!="pending" {t.Fatal("retry did not save")}
}
func TestUnavailableLeaseDoesNotConsumeAnotherCredential(t *testing.T) {
 f:=&leaseFixture{saved:"old",account:"owner",active:"another"};bridgeFixture(t,f)
 a:=App{refreshToken:"old",accountID:"owner"}
 if err:=a.ensureAuthLocked();err==nil||a.manualRequired||a.authState!="recovering" {t.Fatal("busy lease should be recoverable")}
 _,_,commits:=f.snapshot()
 if commits!=0||a.refreshToken!="old" {t.Fatal("rotated without lease")}
}
func TestShutdownPersistenceHasBoundedContext(t *testing.T) {
 f:=&leaseFixture{saved:"old",account:"owner"};bridgeFixture(t,f)
 a:=App{refreshToken:"new",pendingPrevious:"old",accountID:"owner",persistPending:true}
 ctx,cancel:=context.WithCancel(context.Background());cancel()
 a.persistLockedContext(ctx)
 _,_,commits:=f.snapshot()
 if !a.persistPending||a.refreshToken!="new"||commits!=0 {t.Fatal("cancelled save lost credential")}
}

// A crash after Epic issues a replacement refresh token but before D1
// confirms its commit cannot be repaired by reading the old stored token.
// Preserve this explicit failure boundary rather than claiming recovery.
func TestCrashBeforeCredentialCommitDoesNotInventRecovery(t *testing.T) {
 f:=&leaseFixture{saved:"old",account:"owner"}
 bridgeFixture(t,f)
 // Model the process dying immediately after rotation, without committing.
 dying:=App{refreshToken:"new",pendingPrevious:"old",accountID:"owner",persistPending:true}
 if !dying.persistPending {t.Fatal("rotation should remain pending")}
 restarted:=App{accountID:"owner"}
 if err:=restarted.acquireRotationLocked();err!=nil {t.Fatal(err)}
 if restarted.refreshToken!="old" {
  t.Fatal("restart must use only the last durably saved credential")
 }
 restarted.releaseRotationLocked()
 saved,active,commits:=f.snapshot()
 if saved!="old"||active!=""||commits!=0 {
  t.Fatal("crash simulation unexpectedly changed durable credentials")
 }
}

// Simulate losing the lease after Epic rotates a token, before the D1 commit.
// The client must retain the new token, never overwrite a competing writer,
// and recover once it can acquire a new lease.
func TestRotationRecoversAfterLeaseLostBeforeCommit(t *testing.T) {
 f:=&leaseFixture{saved:"old",account:"owner"}
 bridgeFixture(t,f)
 a:=App{refreshToken:"old",accountID:"owner"}
 if err:=a.acquireRotationLocked();err!=nil {t.Fatal(err)}
 a.pendingPrevious="old"
 a.refreshToken="new"
 a.persistPending=true
 f.mu.Lock()
 f.active="another"
 f.mu.Unlock()
 a.persistLocked()
 saved,active,commits:=f.snapshot()
 if saved!="old"||active!="another"||commits!=1||!a.persistPending||a.refreshToken!="new" {
  t.Fatal("lost lease discarded pending credential or overwrote storage")
 }
 f.mu.Lock()
 f.active=""
 f.mu.Unlock()
 a.persistRetry=time.Time{}
 a.persistLocked()
 saved,active,commits=f.snapshot()
 if saved!="new"||active!=""||commits!=2||a.persistPending||a.bridgeStatus!="saved" {
  t.Fatal("did not safely reacquire lease and commit pending credential")
 }
}

// If another instance wins while our commit is pending, its credential
// remains authoritative. Never replace the winning token with our stale one.
func TestRotationDoesNotOverwriteWinnerAfterLeaseLoss(t *testing.T) {
 f:=&leaseFixture{saved:"old",account:"owner"}
 bridgeFixture(t,f)
 a:=App{refreshToken:"old",accountID:"owner"}
 if err:=a.acquireRotationLocked();err!=nil {t.Fatal(err)}
 a.pendingPrevious="old"
 a.refreshToken="pending"
 a.persistPending=true
 f.mu.Lock()
 f.saved="winner"
 f.active=""
 f.mu.Unlock()
 // Simulate the expired lease being discarded before reconciliation.
 a.rotationLease=""
 a.persistLocked()
 saved,active,commits:=f.snapshot()
 if saved!="winner"||active!=""||commits!=0||a.persistPending||a.refreshToken!="winner" {
  t.Fatal("failed to preserve winning credential")
 }
}

func TestInstallTokenPersistsAfterTemporaryCommitFailure(t *testing.T) {
 f:=&leaseFixture{saved:"old",account:"owner",failCommit:true}
 bridgeFixture(t,f)
 a:=App{refreshToken:"old",accountID:"owner",rotationLease:"lease"}
 f.mu.Lock();f.active="lease";f.mu.Unlock()
 token:=&rlapi.EOSTokenResponse{AccessToken:"access-new",RefreshToken:"refresh-new",AccountID:"owner",ExpiresIn:3600}
 if err:=a.installTokenLocked(token);err!=nil {t.Fatal(err)}
 saved,active,_:=f.snapshot()
 if saved!="old"||active!=""||!a.persistPending||a.refreshToken!="refresh-new"||a.accessToken!="access-new" {
  t.Fatal("temporary storage failure lost newly rotated credentials")
 }
 f.mu.Lock();f.failCommit=false;f.mu.Unlock()
 a.persistRetry=time.Time{}
 a.persistLocked()
 saved,active,_=f.snapshot()
 if saved!="refresh-new"||active!=""||a.persistPending||a.bridgeStatus!="saved" {
  t.Fatal("failed to persist new credentials after storage recovered")
 }
}

package main

import (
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

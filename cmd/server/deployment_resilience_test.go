package main

import (
 "testing"
 "time"

 "github.com/dank/rlapi"
)

func TestDuplicateLoginCooldown(t *testing.T){
 a:=&App{}
 before:=time.Now()
 _=a.authFailureLocked("PsyNet",rlapi.ErrDuplicateLogin)
 if a.authRetry.Before(before.Add(45*time.Second)){t.Fatal("reconnect too soon")}
 if a.authState!="recovering"{t.Fatal("expected recovering")}
}

func TestShutdownDoesNotReconnect(t *testing.T){
 a:=&App{}
 a.stopping.Store(true)
 if err:=a.ensureAuthLocked();err==nil{t.Fatal("expected shutdown guard")}
 if err:=a.connectLocked();err==nil{t.Fatal("expected shutdown guard")}
}

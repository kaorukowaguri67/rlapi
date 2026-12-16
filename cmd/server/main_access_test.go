package main

import ("testing";"time")

func TestDashboardVisitorMode(t *testing.T) {
 cases := []struct{
  name,path string
  query,authorized bool
  wantClass string
  wantLogin bool
 }{
  {"public homepage","/",false,false,"",false},
  {"public stats page","/stats",false,false,"",false},
  {"public homepage authorized","/",false,true,"",false},
  {"private debug login","/debug",false,false,"debug-entry login-required",true},
  {"private intro login","/debug/test",false,false,"debug-entry login-required",true},
  {"private debug query login","/",true,false,"debug-entry login-required",true},
  {"authorized debug","/debug",false,true,"debug-entry debug-authorized",false},
  {"authorized intro","/debug/test",false,true,"debug-test",false},
 }
 for _,tc:=range cases { t.Run(tc.name,func(t *testing.T){
  got,login:=dashboardVisitorMode(tc.path,tc.query,tc.authorized)
  if got!=tc.wantClass||login!=tc.wantLogin{t.Fatalf("mode=%q login=%v; want %q %v",got,login,tc.wantClass,tc.wantLogin)}
 })}
}

func TestStatsRecoveryDelay(t *testing.T){
 for _,tc:=range []struct{failures int;seconds int}{{0,15},{1,15},{2,30},{3,60},{100,60}}{
  if got:=statsRecoveryDelay(tc.failures);got!=time.Duration(tc.seconds)*time.Second{t.Fatalf("failures=%d: got %s",tc.failures,got)}
 }
}

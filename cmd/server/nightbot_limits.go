package main

import (
 "net/http"
 "sync"
 "time"
)

// Limit Nightbot traffic independently from ordinary website traffic.
// Per-process only: external gateways should additionally apply distributed quotas.
var nightbotSlots=make(chan struct{},3)
var nightbotBudget=struct{
 sync.Mutex
 window time.Time
 used int
}{}

func acquireNightbotBudget(w http.ResponseWriter) (func(),bool) {
 nightbotBudget.Lock()
 now:=time.Now()
 if now.Sub(nightbotBudget.window)>=time.Minute {
  nightbotBudget.window=now
  nightbotBudget.used=0
 }
 if nightbotBudget.used>=20 {
  nightbotBudget.Unlock()
  w.Header().Set("Retry-After","60")
  http.Error(w,"Nightbot request quota exceeded",http.StatusTooManyRequests)
  return nil,false
 }
 nightbotBudget.used++
 nightbotBudget.Unlock()
 select {
 case nightbotSlots<-struct{}{}:
  return func(){<-nightbotSlots},true
 default:
  w.Header().Set("Retry-After","2")
  http.Error(w,"Nightbot busy",http.StatusTooManyRequests)
  return nil,false
 }
}

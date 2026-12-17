package main

import (
 "fmt"
 "testing"
)
func TestMMRFallbackFreshness(t *testing.T){
 now:=int64(1000)
 old:=int64(700)
 recent:=int64(980)
 rows:=[]mmrLatestRow{{10,600,&recent},{11,600,&recent},{13,600,&recent}}
 if needed,after,valid:=mmrFallbackNeeded(rows,now);needed||after!=recent||!valid{t.Fatal(needed,after,valid)}
 rows[1].Confirmed=&old
 if needed,after,valid:=mmrFallbackNeeded(rows,now);!needed||after!=recent||!valid{t.Fatal(needed,after,valid)}
 rows[1].Confirmed=nil
 if needed,_,valid:=mmrFallbackNeeded(rows,now);!needed||!valid{t.Fatal("new observation is valid evidence")}
 for _,bad:=range [][]mmrLatestRow{rows[:2],{{10,600,nil},{10,600,nil},{13,600,nil}},{{10,1001,nil},{11,600,nil},{13,600,nil}},{{10,800,&old},{11,600,nil},{13,600,nil}}}{
  if _,_,valid:=mmrFallbackNeeded(bad,now);valid{t.Fatal("invalid receipt accepted")}
 }
}
func TestMMRFallbackRevision(t *testing.T){
 var revision int64
 calls:=0
 rows,ok:=readMMRLatest(&revision,func(cursor string)([]byte,error){
  calls++
  if calls==1&&cursor=="0"{return []byte(`{"success":true,"revision":117,"history":[]}`),nil}
  if calls==2&&cursor=="117"{return []byte(`{"success":true,"revision":117,"unchanged":true,"latest":[{"playlist_id":10,"observed_at":1}]}`),nil}
  return nil,fmt.Errorf("unexpected request")
 })
 if !ok||calls!=2||revision!=117||len(rows)!=1{t.Fatal("bad revision read")}
 calls=0
 _,ok=readMMRLatest(&revision,func(cursor string)([]byte,error){calls++;return []byte(`{"success":true,"revision":117,"history":[]}`),nil})
 if ok||calls!=1{t.Fatal("missing latest receipt accepted")}
}

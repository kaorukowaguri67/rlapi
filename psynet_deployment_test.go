package rlapi

import (
 "net/http"
 "net/http/httptest"
 "strings"
 "testing"
 "time"

 "github.com/gorilla/websocket"
)

func TestDuplicateLoginDisconnect(t *testing.T){
 upgrader:=websocket.Upgrader{}
 server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  conn,err:=upgrader.Upgrade(w,r,nil)
  if err!=nil{return}
  defer conn.Close()
  _=conn.WriteControl(websocket.CloseMessage,websocket.FormatCloseMessage(websocket.CloseNormalClosure,"DuplicateLogin"),time.Now().Add(time.Second))
 }))
 defer server.Close()
 rpc,err:=NewPsyNet().establishSocket("ws"+strings.TrimPrefix(server.URL,"http"),"test-player","test-token","test-session")
 if err!=nil{t.Fatal(err)}
 defer rpc.Close()
 rpc.readMessages()
 if rpc.IsConnected()||!rpc.WasDuplicateLogin(){t.Fatal("duplicate login must close and classify connection")}
 if PsyNetFailureCode(ErrDuplicateLogin)!="duplicate_login"{t.Fatal("incorrect diagnostic")}
}

package rlapi

import (
 "context"
 "errors"
 "fmt"
 "net"
 "testing"

 "github.com/gorilla/websocket"
)

func TestPsyNetFailureCode(t *testing.T){
 for _,c:=range []struct{err error;want string}{
  {nil,"ok"},
  {&psyNetError{Type:"DuplicateLogin",Message:"synthetic-secret"},"duplicate_login"},
  {psyNetError{Type:"InvalidAuthTicket",Message:"synthetic-secret"},"auth_ticket_rejected"},
  {&psyNetError{Type:"InvalidBuildID",Message:"synthetic-secret"},"build_rejected"},
  {&psyNetError{Type:"synthetic-secret",Message:"synthetic-secret"},"upstream_rejected"},
  {psyHTTPStatusError{Code:403},"http_403"},
  {psyHTTPStatusError{Code:429},"http_429"},
  {psyHTTPStatusError{Code:503},"http_503"},
  {websocket.ErrBadHandshake,"websocket_handshake"},
  {context.DeadlineExceeded,"timeout"},
  {context.Canceled,"canceled"},
  {&net.DNSError{Err:"synthetic-secret",Name:"synthetic-secret"},"dns_failure"},
  {errors.New("synthetic-secret"),"unclassified"},
 } {
  err:=c.err
  if err!=nil{err=fmt.Errorf("synthetic-secret: %w",err)}
  if got:=PsyNetFailureCode(err);got!=c.want{t.Errorf("want %s got %s",c.want,got)}
 }
}

package rlapi

import (
 "context"
 "fmt"
 "io"
 "net/http"
 "strings"
 "testing"
 "time"
)

type deviceTestTransport func(*http.Request)(*http.Response,error)
func (f deviceTestTransport) RoundTrip(r *http.Request)(*http.Response,error){return f(r)}
func TestDeviceOAuthErrorClassification(t *testing.T){
 for _,c:=range []struct{status int;body,want string}{
  {400,`{"error":"authorization_pending"}`,"authorization_pending"},
  {400,`{"errorCode":"errors.com.epicgames.account.oauth.authorization_pending"}`,"authorization_pending"},
  {400,`{"error":"expired_token"}`,"expired"},
  {400,`{"error":"access_denied"}`,"denied"},
  {400,`{"error":"invalid_grant"}`,"invalid_grant"},
  {401,`{"error":"invalid_client"}`,"client_rejected"},
  {400,`{"error":"invalid_request"}`,"request_rejected"},
  {429,"synthetic-secret","slow_down"},
  {503,"synthetic-secret","temporary_unavailable"},
  {400,`{"error":"synthetic-secret"}`,"upstream_rejected"},
 }{
  if got:=DeviceAuthorizationFailureCode(classifyDeviceOAuthError(c.status,[]byte(c.body)));got!=c.want{t.Errorf("want %s got %s",c.want,got)}
 }
}
func TestDeviceAuthorizationTerminalAndSuccess(t *testing.T){
 for _,c:=range []struct{status int;body,want string}{
  {400,`{"error":"access_denied"}`,"denied"},
  {400,`{"error":"invalid_grant"}`,"invalid_grant"},
  {200,`{"access_token":"synthetic","refresh_token":"synthetic","account_id":"synthetic"}`,"ok"},
  {200,`{}`,"invalid_token_response"},
 }{
  calls:=0
  e:=&EGS{client:&http.Client{Transport:deviceTestTransport(func(r *http.Request)(*http.Response,error){
   calls++;return &http.Response{StatusCode:c.status,Header:make(http.Header),Body:io.NopCloser(strings.NewReader(c.body)),Request:r},nil
  })}}
  ctx,cancel:=context.WithTimeout(context.Background(),time.Second)
  _,err:=e.WaitForDeviceAuthorizationContext(ctx,&DeviceAuthResponse{DeviceCode:"synthetic",Interval:1})
  cancel()
  if got:=DeviceAuthorizationFailureCode(err);got!=c.want||calls!=1{t.Errorf("want %s; got %s; calls %d",c.want,got,calls)}
 }
}
func TestDeviceAuthorizationDeadline(t *testing.T){
 calls:=0
 e:=&EGS{client:&http.Client{Transport:deviceTestTransport(func(r *http.Request)(*http.Response,error){
  calls++;return &http.Response{StatusCode:400,Header:make(http.Header),Body:io.NopCloser(strings.NewReader(`{"error":"authorization_pending"}`)),Request:r},nil
 })}}
 ctx,cancel:=context.WithTimeout(context.Background(),30*time.Millisecond)
 defer cancel()
 _,err:=e.WaitForDeviceAuthorizationContext(ctx,&DeviceAuthResponse{DeviceCode:"synthetic",Interval:5})
 if DeviceAuthorizationFailureCode(err)!="expired"||calls!=1{t.Fatal(fmt.Sprint(err),calls)}
}

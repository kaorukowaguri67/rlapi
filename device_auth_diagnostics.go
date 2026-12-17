package rlapi

import (
 "encoding/json"
 "errors"
 "strings"
)

type deviceOAuthError string
func (e deviceOAuthError) Error() string {return string(e)}

// Never include an upstream response body, arbitrary error code, device code,
// credential or user identifier in a diagnostic.
func classifyDeviceOAuthError(status int,body []byte) error{
 var response struct {Error string `json:"error"`;ErrorCode string `json:"errorCode"`}
 _=json.Unmarshal(body,&response)
 for _,code:=range []string{response.Error,response.ErrorCode}{
  code=strings.ToLower(strings.TrimSpace(code))
  code=strings.TrimPrefix(code,"errors.com.epicgames.account.oauth.")
  code=strings.TrimPrefix(code,"errors.com.epicgames.oauth.")
  switch code{
  case "authorization_pending":return deviceOAuthError("authorization_pending")
  case "slow_down":return deviceOAuthError("slow_down")
  case "expired_token","device_code_expired","expired_device_code":return deviceOAuthError("expired")
  case "access_denied","authorization_declined","authorization_denied":return deviceOAuthError("denied")
  case "invalid_grant","invalid_device_code":return deviceOAuthError("invalid_grant")
  case "invalid_client","unauthorized_client":return deviceOAuthError("client_rejected")
  case "invalid_request","unsupported_grant_type","invalid_scope":return deviceOAuthError("request_rejected")
  }
 }
 if status==429{return deviceOAuthError("slow_down")}
 if status>=500&&status<=599{return deviceOAuthError("temporary_unavailable")}
 return deviceOAuthError("upstream_rejected")
}
func DeviceAuthorizationFailureCode(err error) string{
 if err==nil{return "ok"}
 var code deviceOAuthError
 if errors.As(err,&code){
  switch string(code){
  case "authorization_pending","slow_down","expired","denied","invalid_grant","client_rejected","request_rejected","temporary_unavailable","upstream_rejected","invalid_device_response","invalid_token_response","transport_or_response_error":return string(code)
  }
 }
 return "transport_or_response_error"
}

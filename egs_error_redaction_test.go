package rlapi

import (
 "strings"
 "testing"
)

func TestOAuthErrorRedaction(t *testing.T) {
 cases:=[]struct{name,body,want string}{
  {"Epic error code",`{"errorCode":"errors.com.epicgames.account.oauth.invalid_token","errorMessage":"private-account-identifier"}`,"errors.com.epicgames.account.oauth.invalid_token"},
  {"EOS error code",`{"error":"invalid_grant","error_description":"private-refresh-token"}`,"invalid_grant"},
  {"unsafe code",`{"error":"private secret with spaces"}`,"provider_error"},
  {"unstructured response","private-credential-value","provider_error"},
 }
 for _,tc:=range cases {t.Run(tc.name,func(t *testing.T){
  got:=redactOAuthErrorBody([]byte(tc.body))
  if got!=tc.want {t.Fatalf("code=%q want %q",got,tc.want)}
  if strings.Contains(got,"private") {t.Fatal("error leaked private content")}
 })}
}

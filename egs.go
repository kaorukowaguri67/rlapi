package rlapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	egsUserAgent    = "UELauncher/11.0.1-14907503+++Portal+Release-Live Windows/10.0.19041.1.256.64bit"
	egsClientID     = "34a02cf8f4414e29b15921876da36f9a"
	egsClientSecret = "daafbccc737745039dffe53d94fc76cf"
	egsOAuthURL = "account-public-service-prod.ol.epicgames.com"
	eosDeploymentID = "da32ae9c12ae40e8a112c52e1f17f3ba"
	eosClientID     = "xyza7891p5D7s9R6Gm6moTHWGloerp7B"
	eosSecret       = "Knh18du4NVlFs+3uQ+ZPpDCVto0WYf4yXP8+OcwVt1o"
)

type TokenResponse struct {
	AccessToken    string `json:"access_token"`
	RefreshToken   string `json:"refresh_token"`
	ExpiresIn      int    `json:"expires_in"`
	ExpiresAt      string `json:"expires_at"`
	TokenType      string `json:"token_type"`
	ClientID       string `json:"client_id"`
	InternalClient bool   `json:"internal_client"`
	ClientService  string `json:"client_service"`
	AccountID      string `json:"account_id"`
	DisplayName    string `json:"displayName"`
	App            string `json:"app"`
	InAppID        string `json:"in_app_id"`
	DeviceID       string `json:"device_id"`
}

type EOSTokenResponse struct {
	AccessToken       string   `json:"access_token"`
	RefreshToken      string   `json:"refresh_token"`
	IDToken           string   `json:"id_token"`
	ExpiresIn         int      `json:"expires_in"`
	ExpiresAt         string   `json:"expires_at"`
	RefreshExpiresIn  int      `json:"refresh_expires_in"`
	RefreshExpiresAt  string   `json:"refresh_expires_at"`
	TokenType         string   `json:"token_type"`
	Scope             string   `json:"scope"`
	ClientID          string   `json:"client_id"`
	ApplicationID     string   `json:"application_id"`
	AccountID         string   `json:"account_id"`
	SelectedAccountID string   `json:"selected_account_id"`
	MergedAccounts    []string `json:"merged_accounts"`
	ACR               string   `json:"acr"`
	AuthTime          string   `json:"auth_time"`
}

type DeviceAuthResponse struct {
	UserCode        string `json:"user_code"`
	DeviceCode      string `json:"device_code"`
	VerificationURI string `json:"verification_uri"`
	ExpiresIn       int    `json:"expires_in"`
	Interval        int    `json:"interval"`
}

// Persistent Epic Account Device Auth credentials.
type EpicDeviceAuth struct {
    // Nightbot-only marker: avoid repeated device creation when Epic rejects it.
    NightbotDeviceAttempted bool `json:"nightbot_device_attempted,omitempty"`
	RefreshToken string `json:"refresh_token,omitempty"`
	AccountID   string `json:"account_id"`
	DeviceID    string `json:"device_id"`
	DeviceSecret string `json:"device_secret"`
}

// EGS provides Epic Games authentication.
type EGS struct {
	sessionContext context.Context
	client *http.Client
}

func NewEGS() *EGS {
	return &EGS{
		client: &http.Client{
			Timeout: 30 * time.Second,
            CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// ==========================================
// EGS AUTHENTICATION
// ==========================================

func (e *EGS) GetAuthURL() string {
	loginURL := "https://www.epicgames.com/id/login?redirectUrl="
	redirectURL := fmt.Sprintf(
		"https://www.epicgames.com/id/api/redirect?clientId=%s&responseType=code",
		egsClientID,
	)

	return loginURL + url.QueryEscape(redirectURL)
}
func (e *EGS) AuthenticateWithCode(authCode string) (*TokenResponse, error) {
	return e.requestToken(map[string]string{
		"grant_type": "authorization_code",
		"code":       strings.TrimSpace(authCode),
	})
}

func (e *EGS) AuthenticateWithRefreshToken(refreshToken string) (*TokenResponse, error) {
	return e.requestToken(map[string]string{
		"grant_type":    "refresh_token",
		"refresh_token": refreshToken,
		"token_type":    "eg1",
	})
}

// ==========================================
// CREATE PERSISTENT DEVICE AUTH
// ==========================================

// CreateDeviceAuth creates persistent credentials
// using an already authenticated Epic account.
func (e *EGS) CreateDeviceAuth(
	accessToken string,
	accountID string,
) (*EpicDeviceAuth, error) {

	if accessToken == "" || accountID == "" {
		return nil, fmt.Errorf("missing access token or account ID")
	}

	endpoint := fmt.Sprintf(
		"https://%s/account/api/public/account/%s/deviceAuth",
		egsOAuthURL,
		url.PathEscape(accountID),
	)

	req, err := http.NewRequest(
		http.MethodPost,
		endpoint,
		strings.NewReader("{}"),
	)
	if err != nil {
		return nil, err
	}

	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", egsUserAgent)

	resp, err := e.client.Do(sessionRequest(req, e.sessionContext))
	if err != nil {
		return nil, fmt.Errorf("device auth request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		return nil, fmt.Errorf("device auth creation failed: %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 128*1024+1))
	if err != nil {
		return nil, fmt.Errorf("invalid device auth creation response")
	}
	if len(body) > 128*1024 {
		return nil, fmt.Errorf("Epic device credential response exceeds 128 KiB")
	}

	var result struct {
		AccountID string `json:"accountId"`
		DeviceID  string `json:"deviceId"`
		Secret    string `json:"secret"`
	}

	if err := json.Unmarshal(body, &result); err != nil {
		return nil, err
	}

	if !strings.EqualFold(result.AccountID, accountID) {
		return nil, fmt.Errorf("Epic returned mismatched device account identity")
	}
	if result.DeviceID == "" || result.Secret == "" {
		return nil, fmt.Errorf("Epic returned incomplete device credentials")
	}

	return &EpicDeviceAuth{
		AccountID:    result.AccountID,
		DeviceID:     result.DeviceID,
		DeviceSecret: result.Secret,
	}, nil
}

// ==========================================
// LOGIN USING PERSISTENT DEVICE AUTH
// ==========================================

func (e *EGS) AuthenticateWithDeviceAuth(
	device *EpicDeviceAuth,
) (*TokenResponse, error) {

	if device == nil ||
		device.AccountID == "" ||
		device.DeviceID == "" ||
		device.DeviceSecret == "" {
		return nil, fmt.Errorf("invalid device auth credentials")
	}

	return e.requestToken(map[string]string{
		"grant_type": "device_auth",
		"account_id": device.AccountID,
		"device_id":  device.DeviceID,
		"secret":     device.DeviceSecret,
		"token_type": "eg1",
	})
}

// ==========================================
// TOKEN REQUEST
// ==========================================

// OAuth failures can include account identifiers and provider diagnostics.
// Keep stable error codes for classification without logging the raw response.
func redactOAuthErrorBody(body []byte) string {
 var payload struct { ErrorCode string `json:"errorCode"`; Error string `json:"error"` }
 if json.Unmarshal(body,&payload)==nil {
  code:=payload.ErrorCode
  if code=="" {code=payload.Error}
  if code!="" && len(code)<=128 {
   for _,r:=range code {if !(r>='a'&&r<='z'||r>='A'&&r<='Z'||r>='0'&&r<='9'||r=='_'||r=='-'||r=='.') {return "provider_error"}}
   return code
  }
 }
 return "provider_error"
}

func (e *EGS) requestToken(params map[string]string) (*TokenResponse, error) {
	form := url.Values{}

	for k, v := range params {
		form.Set(k, v)
	}

	req, err := http.NewRequest(
		http.MethodPost,
		fmt.Sprintf("https://%s/account/api/oauth/token", egsOAuthURL),
		strings.NewReader(form.Encode()),
	)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", egsUserAgent)

	auth := base64.StdEncoding.EncodeToString(
		[]byte(egsClientID + ":" + egsClientSecret),
	)

	req.Header.Set("Authorization", "Basic "+auth)

	resp, err := e.client.Do(sessionRequest(req, e.sessionContext))
	if err != nil {
		return nil, fmt.Errorf("failed to send request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 128*1024+1))
	if err != nil {
		return nil, err
	}
	if len(body) > 128*1024 { return nil, fmt.Errorf("Epic authentication response exceeds 128 KiB") }

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf(
			"authentication failed: %s: %s",
			resp.Status,
			redactOAuthErrorBody(body),
		)
	}

	var tokenResp TokenResponse

	if err := json.Unmarshal(body, &tokenResp); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	return &tokenResp, nil
}

// ==========================================
// EOS AUTHENTICATION
// ==========================================

func (e *EGS) GetExchangeCode(accessToken string) (string, error) {
	req, err := http.NewRequest(
		"GET",
		fmt.Sprintf("https://%s/account/api/oauth/exchange", egsOAuthURL),
		nil,
	)
	if err != nil {
		return "", err
	}

	req.Header.Set("Authorization", "bearer "+accessToken)
	req.Header.Set("User-Agent", egsUserAgent)

	resp, err := e.client.Do(sessionRequest(req, e.sessionContext))
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("exchange code request failed: HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 128*1024+1))
	if err != nil || len(body) > 128*1024 {
		return "", fmt.Errorf("invalid exchange code request response")
	}

	var result struct {
		Code string `json:"code"`
	}

	if err := json.Unmarshal(body, &result); err != nil {
		return "", err
	}

	return result.Code, nil
}

func (e *EGS) ExchangeEOSToken(exchangeCode string) (*EOSTokenResponse, error) {
	return e.requestEOSToken(map[string]string{
		"grant_type":    "exchange_code",
		"exchange_code": exchangeCode,
	})
}

func (e *EGS) ExchangeEOSTokenFromSteam(steamTicket string) (*EOSTokenResponse, error) {
	return e.requestEOSToken(map[string]string{
		"grant_type":          "external_auth",
		"external_auth_type":  "steam_session_ticket",
		"external_auth_token": steamTicket,
	})
}

func (e *EGS) RefreshEOSToken(refreshToken string) (*EOSTokenResponse, error) {
	return e.requestEOSToken(map[string]string{
		"grant_type":    "refresh_token",
		"refresh_token": refreshToken,
	})
}

func (e *EGS) requestEOSToken(params map[string]string) (*EOSTokenResponse, error) {
	return e.requestEOSTokenContext(context.Background(), params)
}

func (e *EGS) requestEOSTokenContext(ctx context.Context, params map[string]string) (*EOSTokenResponse, error) {
	form := url.Values{}

	for k, v := range params {
		form.Set(k, v)
	}

	form.Set("deployment_id", eosDeploymentID)
	form.Set("scope", "basic_profile")

	req, err := http.NewRequestWithContext(ctx,
		"POST",
		"https://api.epicgames.dev/epic/oauth/v2/token",
		strings.NewReader(form.Encode()),
	)
	if err != nil {
		return nil, err
	}

	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	auth := base64.StdEncoding.EncodeToString(
		[]byte(eosClientID + ":" + eosSecret),
	)

	req.Header.Set("Authorization", "Basic "+auth)
	req.Header.Set("User-Agent", egsUserAgent)

	resp, err := e.client.Do(sessionRequest(req, e.sessionContext))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 128*1024+1))
	if err != nil {
		return nil, err
	}
	if len(body) > 128*1024 { return nil, fmt.Errorf("Epic authentication response exceeds 128 KiB") }

	if resp.StatusCode != http.StatusOK {
		if params["grant_type"] == "device_code" { return nil, classifyDeviceOAuthError(resp.StatusCode, body) }
		return nil, fmt.Errorf(
			"EOS authentication failed: %s: %s",
			resp.Status,
			redactOAuthErrorBody(body),
		)
	}

	var tokenResp EOSTokenResponse

	if err := json.Unmarshal(body, &tokenResp); err != nil {
		return nil, err
	}

	return &tokenResp, nil
}

// ==========================================
// EXISTING OAUTH DEVICE LOGIN
// ==========================================

func (e *EGS) AuthenticateWithDevice() (*DeviceAuthResponse, error) {
	req, err := http.NewRequest(
		"POST",
		"https://api.epicgames.dev/epic/oauth/v2/deviceAuthorization",
		strings.NewReader("client_id="+eosClientID),
	)
	if err != nil {
		return nil, err
	}

	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", egsUserAgent)

	resp, err := e.client.Do(sessionRequest(req, e.sessionContext))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("device authorization failed: HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 128*1024+1))
	if err != nil || len(body) > 128*1024 {
		return nil, fmt.Errorf("invalid device authorization response")
	}

	var result DeviceAuthResponse

	if err := json.Unmarshal(body, &result); err != nil {
		return nil, err
	}

	verification, err := url.Parse(result.VerificationURI)
	if err != nil || verification.Scheme != "https" || verification.User != nil || verification.Port() != "" {
		return nil, fmt.Errorf("invalid Epic verification URL")
	}
	host := strings.ToLower(verification.Hostname())
	if host != "epicgames.com" && !strings.HasSuffix(host, ".epicgames.com") {
		return nil, fmt.Errorf("invalid Epic verification host")
	}
	// RFC 8628 section 3.5 defaults an omitted polling interval to five seconds.
	if result.Interval == 0 {
		result.Interval = 5
	}
	if result.UserCode == "" || result.DeviceCode == "" || result.ExpiresIn <= 0 || result.ExpiresIn > 86400 || result.Interval < 0 || result.Interval > 86400 {
		return nil, fmt.Errorf("incomplete Epic device response")
	}
	return &result, nil
}

func (e *EGS) WaitForDeviceAuthorization(device *DeviceAuthResponse) (*EOSTokenResponse, error) {
 if device==nil||device.ExpiresIn<=0||device.ExpiresIn>86400{return nil,deviceOAuthError("invalid_device_response")}
 ctx,cancel:=context.WithTimeout(context.Background(),time.Duration(device.ExpiresIn)*time.Second)
 defer cancel()
 return e.WaitForDeviceAuthorizationContext(ctx,device)
}

func (e *EGS) WaitForDeviceAuthorizationContext(ctx context.Context,device *DeviceAuthResponse) (*EOSTokenResponse,error){
 if device==nil||device.DeviceCode==""||device.Interval<=0||device.Interval>86400{return nil,deviceOAuthError("invalid_device_response")}
 interval:=time.Duration(device.Interval)*time.Second
 for {
  if ctx.Err()!=nil{return nil,deviceOAuthError("expired")}
  token,err:=e.requestEOSTokenContext(ctx,map[string]string{"grant_type":"device_code","device_code":device.DeviceCode})
  if ctx.Err()!=nil{return nil,deviceOAuthError("expired")}
  if err==nil {
   if token==nil||token.AccessToken==""||token.RefreshToken==""||token.AccountID==""{return nil,deviceOAuthError("invalid_token_response")}
   return token,nil
  }
  code:=DeviceAuthorizationFailureCode(err)
  switch code {
  case "authorization_pending":
  case "slow_down","temporary_unavailable":
   if interval<60*time.Second{interval+=5*time.Second;if interval>60*time.Second{interval=60*time.Second}}
  default:return nil,deviceOAuthError(code)
  }
  timer:=time.NewTimer(interval)
  select{
  case <-ctx.Done():timer.Stop();return nil,deviceOAuthError("expired")
  case <-timer.C:
  }
 }
}

// ==========================================
// TOKEN REVOCATION
// ==========================================

func (e *EGS) RevokeEOSToken(accessToken string) error {
	form := url.Values{}
	form.Set("token", accessToken)

	req, err := http.NewRequest(
		"POST",
		"https://api.epicgames.dev/epic/oauth/v2/revoke",
		strings.NewReader(form.Encode()),
	)
	if err != nil {
		return err
	}

	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", egsUserAgent)

	resp, err := e.client.Do(sessionRequest(req, e.sessionContext))
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusNoContent {
		return fmt.Errorf("unexpected status code: %s", resp.Status)
	}

	return nil
}

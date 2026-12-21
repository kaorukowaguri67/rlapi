package rlapi

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func recoveryFixture(status int, body string) *EGS {
	e := NewEGS()
	e.client.Transport = deviceTestTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	return e
}

func TestRecoveryResponsesBoundedAndPrivate(t *testing.T) {
	for _, status := range []int{400, 200} {
		body := "private-fixture"
		if status == 200 {
			body = `{"code":"private-fixture"}` + strings.Repeat(" ", 128*1024)
		}
		e := recoveryFixture(status, body)
		_, a := e.AuthenticateWithDevice()
		_, b := e.GetExchangeCode("fixture")
		_, c := e.CreateDeviceAuth("fixture", "fixture")
		for _, err := range []error{a, b, c} {
			if err == nil || strings.Contains(err.Error(), "private-fixture") {
				t.Fatal("unsafe provider response")
			}
		}
	}
}

func TestRecoveryVerificationDestination(t *testing.T) {
	for _, target := range []string{"https://www.epicgames.com/activate", "https://epicgames.com/id/activate", "http://epicgames.com", "https://epicgames.com.example.invalid", "https://name@epicgames.com", "javascript:void(0)"} {
		data, _ := json.Marshal(DeviceAuthResponse{VerificationURI: target, DeviceCode: "fixture", UserCode: "fixture", ExpiresIn: 300})
		_, err := recoveryFixture(200, string(data)).AuthenticateWithDevice()
		if (err == nil) != strings.HasSuffix(target, "/activate") {
			t.Errorf("wrong decision for %s", target)
		}
	}
}

func TestRecoveryPollingDefaults(t *testing.T) {
	device, err := recoveryFixture(200, `{"verification_uri":"https://www.epicgames.com/activate","user_code":"user","device_code":"device","expires_in":300}`).AuthenticateWithDevice()
	if err != nil || device.Interval != 5 {
		t.Fatal("missing polling interval should default to five seconds")
	}
}

package rlapi

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

type deviceCreationRoundTrip func(*http.Request) (*http.Response, error)

func (f deviceCreationRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestCreateDeviceAuthSuccessAndIdentity(t *testing.T) {
	account := strings.Repeat("a", 32)
	for _, status := range []int{http.StatusOK, http.StatusCreated} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			client := NewEGS()
			client.client.Transport = deviceCreationRoundTrip(func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodPost || !strings.HasSuffix(r.URL.Path, "/"+account+"/deviceAuth") ||
					r.Header.Get("Authorization") != "Bearer synthetic-token" ||
					r.Header.Get("Content-Type") != "application/json" {
					t.Errorf("invalid creation request")
				}
				body := fmt.Sprintf(`{"accountId":%q,"deviceId":"synthetic-device","secret":"synthetic-secret"}`, account)
				return &http.Response{StatusCode: status, Status: fmt.Sprintf("%d success", status),
					Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
			})
			got, err := client.CreateDeviceAuth("synthetic-token", account)
			if err != nil || got == nil || got.AccountID != account ||
				got.DeviceID != "synthetic-device" || got.DeviceSecret != "synthetic-secret" {
				t.Fatalf("device auth invalid: %v", err)
			}
		})
	}
}

func TestCreateDeviceAuthRejectsInvalidAndLeakingResponses(t *testing.T) {
	account := strings.Repeat("a", 32)
	for _, tc := range []struct {
		name   string
		status int
		body   string
		want   string
	}{
		{"wrong account", 200, fmt.Sprintf(`{"accountId":%q,"deviceId":"dev","secret":"synthetic-secret"}`, strings.Repeat("b", 32)), "mismatched"},
		{"missing account", 201, `{"deviceId":"dev","secret":"synthetic-secret"}`, "mismatched"},
		{"missing secret", 201, fmt.Sprintf(`{"accountId":%q,"deviceId":"dev"}`, account), "incomplete"},
		{"forbidden redacted", 403, `{"errorMessage":"private-secret-value","error":"invalid_grant"}`, "device auth creation failed: 403"},
		{"unstructured forbidden", 403, "private-secret-value", "device auth creation failed: 403"},
		{"oversized response", 200, strings.Repeat("x", 128*1024+10), "exceeds 128 KiB"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := NewEGS()
			client.client.Transport = deviceCreationRoundTrip(func(r *http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: tc.status, Status: fmt.Sprintf("%d error", tc.status),
					Header: make(http.Header), Body: io.NopCloser(strings.NewReader(tc.body)), Request: r}, nil
			})
			got, err := client.CreateDeviceAuth("synthetic-token", account)
			if got != nil || err == nil || !strings.Contains(err.Error(), tc.want) ||
				strings.Contains(err.Error(), "private-secret-value") {
				t.Fatalf("unexpected result or potential secret exposure: %v", err)
			}
		})
	}
}

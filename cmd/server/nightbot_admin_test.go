package main

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestNightbotAdminRouteAllowlist(t *testing.T) {
	hash := strings.Repeat("a", 64)
	for _, tc := range []struct {
		method, query, route, suffix string
		ok                           bool
	}{
		{http.MethodGet, "", "controls", "", true},
		{http.MethodPost, "classify=1", "classify", "", true},
		{http.MethodGet, "op=commands&page=12", "commands", "?page=12", true},
		{http.MethodGet, "op=commands/channels&token_hash=" + hash, "commands/channels", "?token_hash=" + hash, true},
		{http.MethodGet, "op=channels&page=0", "channels", "?page=0", true},
		{http.MethodPost, "op=commands/state", "commands/state", "", true},
		{http.MethodPost, "op=account", "account", "", true},
		{http.MethodPost, "op=alias", "alias", "", true},
		{http.MethodGet, "op=commands/state", "", "", false},
		{http.MethodPost, "op=commands", "", "", false},
		{http.MethodGet, "op=commands&page=-1", "", "", false},
		{http.MethodGet, "op=commands/channels&token_hash=bad", "", "", false},
		{http.MethodPost, "op=../internal/auth", "", "", false},
	} {
		params, _ := url.ParseQuery(tc.query)
		route, suffix, ok := nightbotAdminRoute(tc.method, params)
		if route != tc.route || suffix != tc.suffix || ok != tc.ok {
			t.Errorf("%s %s: %q %q %v", tc.method, tc.query, route, suffix, ok)
		}
	}
}

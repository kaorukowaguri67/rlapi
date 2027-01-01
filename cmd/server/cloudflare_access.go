package main

import (
	"errors"
	"net/http"
	"net/url"
	"os"
	"strings"
)

// accessTransport attaches a service token only to explicitly configured HTTPS
// bridge origins. The underlying client refuses redirects.
type accessTransport struct {
	next http.RoundTripper
}

func bridgeOrigin(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return nil, errors.New("invalid Access bridge URL")
	}
	return u, nil
}

func (t accessTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	signed := os.Getenv("RLAPI_STANDALONE") == "true"
	if sharedNightbotMode() {
		origin, err := bridgeOrigin(os.Getenv("NIGHTBOT_ADMIN_ORIGIN"))
		if err == nil && req.URL.Scheme == "https" && strings.EqualFold(req.URL.Host, origin.Host) {
			path := req.URL.Path
			signed = path == "/internal/nightbot-credentials" || path == "/internal/adapter-nonce" || strings.HasPrefix(path, "/nightbot/api/admin/")
		}
	}
	if signed {
		req = req.Clone(req.Context())
		if err := signStandalone(req); err != nil {
			return nil, err
		}
	}
	id, secret := os.Getenv("CF_ACCESS_CLIENT_ID"), os.Getenv("CF_ACCESS_CLIENT_SECRET")
	if id == "" && secret == "" {
		return t.next.RoundTrip(req)
	}
	if strings.TrimSpace(id) == "" || strings.TrimSpace(secret) == "" {
		return nil, errors.New("incomplete Cloudflare Access service token")
	}
	targetURL := *req.URL
	targetURL.RawQuery = ""
	target, err := bridgeOrigin(targetURL.String())
	if err != nil {
		return nil, err
	}
	allowed := false
	for _, raw := range []string{os.Getenv("AUTH_BRIDGE_URL"), os.Getenv("NIGHTBOT_ADMIN_ORIGIN")} {
		if raw == "" {
			continue
		}
		configured, err := bridgeOrigin(raw)
		if err != nil {
			return nil, err
		}
		if strings.EqualFold(target.Host, configured.Host) {
			allowed = true
		}
	}
	if !allowed {
		return nil, errors.New("Access bridge destination not configured")
	}
	copy := req.Clone(req.Context())
	copy.Header.Set("CF-Access-Client-Id", id)
	copy.Header.Set("CF-Access-Client-Secret", secret)
	return t.next.RoundTrip(copy)
}

package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

var standaloneSecret = regexp.MustCompile("^[a-f0-9]{64}$")

func requestMAC(r *http.Request, key, timestamp, nonce string, body []byte) []byte {
	hash := sha256.Sum256(body)
	var encoded bytes.Buffer
	enc := json.NewEncoder(&encoded)
	enc.SetEscapeHTML(false)
	_ = enc.Encode([]string{r.Method, r.URL.RequestURI(), timestamp, nonce,
		r.Header.Get("Nightbot-Owner"), r.Header.Get("Nightbot-Fence"), r.Header.Get("Nightbot-Action"), hex.EncodeToString(hash[:])})
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write(bytes.TrimSuffix(encoded.Bytes(), []byte("\n")))
	return mac.Sum(nil)
}

func signStandalone(r *http.Request) error {
	key := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !standaloneSecret.MatchString(key) || r.URL.Scheme != "https" {
		return fmt.Errorf("invalid standalone bridge configuration")
	}
	var body []byte
	if r.Body != nil {
		var err error
		body, err = io.ReadAll(io.LimitReader(r.Body, 65537))
		r.Body.Close()
		if err != nil || len(body) > 65536 {
			return fmt.Errorf("invalid standalone request body")
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
	}
	timestamp := strconv.FormatInt(time.Now().Unix(), 10)
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return err
	}
	nonce := hex.EncodeToString(random[:])
	r.Header.Del("Authorization")
	r.Header.Set("X-RL-Time", timestamp)
	r.Header.Set("X-RL-Nonce", nonce)
	r.Header.Set("X-RL-Signature", hex.EncodeToString(requestMAC(r, key, timestamp, nonce, body)))
	return nil
}

func standaloneHandler(next http.Handler) http.Handler {
	var mu sync.Mutex
	var minute int64
	var attempts int
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		path := r.URL.Path
		if r.URL.EscapedPath() != path || strings.Contains(path, "//") {
			http.NotFound(w, r)
			return
		}
		if path == "/health" && r.Method == "GET" {
			next.ServeHTTP(w, r)
			return
		}
		var key string
		switch path {
		case "/auth/nightbot", "/auth/nightbot/egs":
			if os.Getenv("NIGHTBOT_ENABLED") != "true" || (r.Method != "GET" && r.Method != "POST") {
				http.NotFound(w, r)
				return
			}
		case "/internal/nightbot/identity", "/internal/nightbot/stats":
			if os.Getenv("NIGHTBOT_ENABLED") != "true" || r.Method != "POST" {
				http.NotFound(w, r)
				return
			}
			key = os.Getenv("NIGHTBOT_IDENTITY_KEY")
			if path == "/internal/nightbot/stats" {
				key = os.Getenv("NIGHTBOT_STATS_KEY")
			}
			if !standaloneSecret.MatchString(key) {
				http.Error(w, "Unavailable", 503)
				return
			}
		default:
			http.NotFound(w, r)
			return
		}
		if r.Method == "POST" && key == "" && !debugSameOrigin(r) {
			http.Error(w, "Forbidden", 403)
			return
		}
		now := time.Now().Unix()
		if key == "" {
			mu.Lock()
			if minute != now/60 {
				minute = now / 60
				attempts = 0
			}
			attempts++
			limited := attempts > 60
			mu.Unlock()
			if limited {
				http.Error(w, "Try again shortly", 429)
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		timestamp, nonce := r.Header.Get("X-RL-Time"), r.Header.Get("X-RL-Nonce")
		t, err := strconv.ParseInt(timestamp, 10, 64)
		nonceBytes, nonceErr := hex.DecodeString(nonce)
		mac, macErr := hex.DecodeString(r.Header.Get("X-RL-Signature"))
		if err != nil || nonceErr != nil || len(nonceBytes) != 16 || macErr != nil || t < now-30 || t > now+30 {
			http.Error(w, "Unauthorized", 401)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1024))
		if err != nil {
			http.Error(w, "Invalid body", 400)
			return
		}
		if !hmac.Equal(mac, requestMAC(r, key, timestamp, nonce, body)) {
			http.Error(w, "Unauthorized", 401)
			return
		}
		if status := claimAdapterNonce(r, nonce, t); status != 204 {
			http.Error(w, "Replay protection unavailable or request rejected", status)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+key)
		next.ServeHTTP(w, r)
	})
}

// Shared mode keeps the existing Nightbot Worker and its signing keys.
func sharedNightbotMode() bool {
	return os.Getenv("RLAPI_STANDALONE") != "true" && os.Getenv("NIGHTBOT_ENABLED") == "true" && os.Getenv("NIGHTBOT_SHARED_INSTANCE") == "true"
}

func sharedNightbotHandler(next http.Handler) http.Handler {
	signed := standaloneHandler(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/internal/nightbot/identity", "/internal/nightbot/stats":
			signed.ServeHTTP(w, r)
		default:
			next.ServeHTTP(w, r)
		}
	})
}

func claimAdapterNonce(r *http.Request, nonce string, when int64) int {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	base := strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"), "/"), "/internal/auth")
	key := os.Getenv("AUTH_BRIDGE_SECRET")
	if sharedNightbotMode() {
		base = strings.TrimRight(os.Getenv("NIGHTBOT_ADMIN_ORIGIN"), "/")
		key = os.Getenv("NIGHTBOT_ADAPTER_NONCE_KEY")
	}
	body, _ := json.Marshal(map[string]any{"nonce": nonce, "time": when})
	req, err := http.NewRequestWithContext(ctx, "POST", base+"/internal/adapter-nonce", bytes.NewReader(body))
	if err != nil {
		return 503
	}
	req.Header.Set("Authorization", "Bearer "+key)
	response, err := bridgeClient.Do(req)
	if err != nil {
		return 503
	}
	defer response.Body.Close()
	if response.StatusCode == 204 || response.StatusCode == 429 {
		return response.StatusCode
	}
	return 503
}

// Validate the explicit opt-in before serving. Nightbot secrets must
// remain distinct from primary authentication, including the nonce key.
func validateSharedNightbotConfig() error {
	if !nbEpicID.MatchString(strings.TrimSpace(os.Getenv("PRIMARY_EPIC_ACCOUNT_ID"))) {
		return fmt.Errorf("configure PRIMARY_EPIC_ACCOUNT_ID for shared Nightbot")
	}
	main, mainErr := bridgeOrigin(os.Getenv("AUTH_BRIDGE_URL"))
	nightbot, botErr := bridgeOrigin(os.Getenv("NIGHTBOT_ADMIN_ORIGIN"))
	if mainErr != nil || botErr != nil || strings.EqualFold(main.Host, nightbot.Host) || (nightbot.Path != "" && nightbot.Path != "/") {
		return fmt.Errorf("shared Nightbot requires a separate HTTPS credential Worker origin")
	}
	enc := os.Getenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY")
	raw, err := base64.StdEncoding.DecodeString(enc)
	if err != nil || len(raw) != 32 {
		return fmt.Errorf("configure NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY")
	}
	seen := map[string]bool{os.Getenv("AUTH_BRIDGE_SECRET"): true, os.Getenv("WEBADMIN_PASSWORD"): true, enc: true}
	for _, name := range []string{"NIGHTBOT_ADMIN_API_KEY", "NIGHTBOT_CREDENTIAL_STORE_KEY", "NIGHTBOT_IDENTITY_KEY", "NIGHTBOT_STATS_KEY", "NIGHTBOT_ADAPTER_NONCE_KEY"} {
		key := os.Getenv(name)
		if !standaloneSecret.MatchString(key) || seen[key] {
			return fmt.Errorf("configure a unique 32-byte hex key for %s", name)
		}
		seen[key] = true
	}
	return nil
}

func validateStandaloneConfig() error {
	if _, err := bridgeOrigin(os.Getenv("AUTH_BRIDGE_URL")); err != nil {
		return fmt.Errorf("configure the HTTPS AUTH_BRIDGE_URL")
	}
	keys := []string{"AUTH_BRIDGE_SECRET", "WEBADMIN_PASSWORD"}
	if os.Getenv("NIGHTBOT_ENABLED") == "true" {
		if !nbEpicID.MatchString(strings.TrimSpace(os.Getenv("PRIMARY_EPIC_ACCOUNT_ID"))) {
			return fmt.Errorf("configure PRIMARY_EPIC_ACCOUNT_ID for Nightbot account exclusion")
		}
		if _, err := bridgeOrigin(os.Getenv("NIGHTBOT_ADMIN_ORIGIN")); err != nil {
			return fmt.Errorf("configure the HTTPS NIGHTBOT_ADMIN_ORIGIN")
		}
		if decoded, err := base64.StdEncoding.DecodeString(os.Getenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY")); err != nil || len(decoded) != 32 {
			return fmt.Errorf("configure NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY")
		}
		keys = append(keys, "NIGHTBOT_ADMIN_API_KEY", "NIGHTBOT_CREDENTIAL_STORE_KEY", "NIGHTBOT_IDENTITY_KEY", "NIGHTBOT_STATS_KEY")
	}
	seen := make(map[string]bool)
	for _, name := range keys {
		key := os.Getenv(name)
		if !standaloneSecret.MatchString(key) || seen[key] {
			return fmt.Errorf("configure a unique 32-byte hex key for %s", name)
		}
		seen[key] = true
	}
	if (os.Getenv("CF_ACCESS_CLIENT_ID") == "") != (os.Getenv("CF_ACCESS_CLIENT_SECRET") == "") {
		return fmt.Errorf("configure both optional Cloudflare Access values")
	}
	return nil
}

// Call under the app lock. Standalone needs only the public account identifier.
func (a *App) nightbotPrimaryID() string {
	if a.standalone {
		return strings.TrimSpace(os.Getenv("PRIMARY_EPIC_ACCOUNT_ID"))
	}
	if sharedNightbotMode() {
		pinned := strings.TrimSpace(os.Getenv("PRIMARY_EPIC_ACCOUNT_ID"))
		if !nbEpicID.MatchString(pinned) || (a.accountID != "" && !strings.EqualFold(a.accountID, pinned)) {
			return ""
		}
		return pinned
	}
	return a.accountID
}

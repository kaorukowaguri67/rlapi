package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/dank/rlapi"
)

var errNightbotStore = errors.New("Nightbot credential store unavailable")

func (l *botLease) request(method, action string, device *rlapi.EpicDeviceAuth) (*rlapi.EpicDeviceAuth, error) {
	if l == nil {
		return nil, errNightbotStore
	}
	ctx, cancel := context.WithTimeout(l.ctx, 5*time.Second)
	defer cancel()
	base := strings.TrimRight(os.Getenv("NIGHTBOT_ADMIN_ORIGIN"), "/")
	key := os.Getenv("NIGHTBOT_CREDENTIAL_STORE_KEY")
	encryptionKey, err := base64.StdEncoding.DecodeString(os.Getenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY"))
	if _, errURL := bridgeOrigin(base); errURL != nil || len(key) < 32 || key == os.Getenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY") || key == os.Getenv("AUTH_BRIDGE_SECRET") || key == os.Getenv("NIGHTBOT_ADMIN_API_KEY") || err != nil || len(encryptionKey) != 32 {
		return nil, errNightbotStore
	}
	block, err := aes.NewCipher(encryptionKey)
	if err != nil {
		return nil, errNightbotStore
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, errNightbotStore
	}
	var body io.Reader
	if method == http.MethodPost {
		if device == nil || !validStoredNightbotCredential(*device) {
			return nil, errNightbotStore
		}
		plaintext, err := json.Marshal(device)
		if err != nil {
			return nil, errNightbotStore
		}
		nonce := make([]byte, gcm.NonceSize())
		if _, err = rand.Read(nonce); err != nil {
			return nil, errNightbotStore
		}
		data := gcm.Seal(nonce, nonce, plaintext, []byte("rlapi-nightbot-device-v1"))
		body = strings.NewReader(base64.StdEncoding.EncodeToString(data))
	}
	req, err := http.NewRequestWithContext(ctx, method, base+"/internal/nightbot-credentials", body)
	if err != nil {
		return nil, errNightbotStore
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Nightbot-Owner", l.owner)
	req.Header.Set("Nightbot-Fence", l.fence)
	req.Header.Set("Nightbot-Action", action)
	resp, err := bridgeClient.Do(req)
	if err != nil {
		log.Printf("Nightbot store transport failure: method=%s action=%s", method, action)
		return nil, errNightbotStore
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		log.Printf("Nightbot store rejected: method=%s action=%s status=%d", method, action, resp.StatusCode)
	}
	if action == "acquire" {
		var result struct{ Fence int64 }
		raw, e := io.ReadAll(io.LimitReader(resp.Body, 129))
		if resp.StatusCode != 200 || e != nil || len(raw) > 128 || json.Unmarshal(raw, &result) != nil || result.Fence <= 0 {
			log.Printf("Nightbot lease acquisition response invalid: status=%d", resp.StatusCode)
			return nil, errNightbotStore
		}
		l.fence = strconv.FormatInt(result.Fence, 10)
		return nil, nil
	}
	if method != http.MethodGet {
		if resp.StatusCode != http.StatusNoContent {
			return nil, errNightbotStore
		}
		return nil, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, errNightbotStore
	}
	var stored struct{ Ciphertext string }
	raw, e := io.ReadAll(io.LimitReader(resp.Body, 8193))
	if e != nil || len(raw) > 8192 || json.Unmarshal(raw, &stored) != nil {
		return nil, errNightbotStore
	}
	if stored.Ciphertext == "" {
		return nil, nil
	}
	data, err := base64.StdEncoding.DecodeString(stored.Ciphertext)
	if err != nil || len(data) < gcm.NonceSize() {
		return nil, errNightbotStore
	}
	plaintext, err := gcm.Open(nil, data[:gcm.NonceSize()], data[gcm.NonceSize():], []byte("rlapi-nightbot-device-v1"))
	if err != nil {
		return nil, errNightbotStore
	}
	var result rlapi.EpicDeviceAuth
	dec := json.NewDecoder(bytes.NewReader(plaintext))
	dec.DisallowUnknownFields()
	if dec.Decode(&result) != nil || dec.Decode(new(any)) != io.EOF || !validStoredNightbotCredential(result) {
		return nil, errNightbotStore
	}
	return &result, nil
}

func validStoredNightbotCredential(d rlapi.EpicDeviceAuth) bool {
	return nbEpicID.MatchString(d.AccountID) && ((d.RefreshToken != "" && len(d.RefreshToken) <= 4096 && d.DeviceID == "" && d.DeviceSecret == "") || (d.RefreshToken == "" && d.DeviceID != "" && d.DeviceSecret != ""))
}

package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"

	"github.com/dank/rlapi"
)

var errNightbotStore = errors.New("Nightbot credential store unavailable")

func nightbotStore(method string, device *rlapi.EpicDeviceAuth) (*rlapi.EpicDeviceAuth, error) {
	base := strings.TrimRight(os.Getenv("NIGHTBOT_ADMIN_ORIGIN"), "/")
	key := os.Getenv("NIGHTBOT_CREDENTIAL_STORE_KEY")
	encryptionKey, err := base64.StdEncoding.DecodeString(os.Getenv("NIGHTBOT_CREDENTIAL_ENCRYPTION_KEY"))
	if _, errURL := bridgeOrigin(base); errURL != nil || len(key) < 32 || key == os.Getenv("AUTH_BRIDGE_SECRET") || key == os.Getenv("NIGHTBOT_ADMIN_API_KEY") || err != nil || len(encryptionKey) != 32 {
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
		if device == nil {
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
	req, err := http.NewRequest(method, base+"/internal/nightbot-credentials", body)
	if err != nil {
		return nil, errNightbotStore
	}
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := bridgeClient.Do(req)
	if err != nil {
		return nil, errNightbotStore
	}
	defer resp.Body.Close()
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
	if json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&stored) != nil {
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
	if dec.Decode(&result) != nil || !nbEpicID.MatchString(result.AccountID) || result.DeviceID == "" || result.DeviceSecret == "" {
		return nil, errNightbotStore
	}
	return &result, nil
}

package main

import (
	"context"
	"compress/gzip"
	"crypto/sha256"
	"crypto/rand"
	"encoding/base64"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"regexp"
	"runtime"
	"runtime/metrics"
	"sort"
	"io"
	"io/fs"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dank/rlapi"
)

//go:embed web/index.html web/style.css web/app.js web/rl-shield.webp web/rl-shield-padded.svg web/manifest.webmanifest web/sw.js web/pwa-offline.html web/pwa.js web/pwa-icons/*.png
var dashboardFiles embed.FS

var rankPlayerID = os.Getenv("RL_PLAYER_ID")

func trackerURL() string {
	return "https://rocketleague.tracker.network/rocket-league/profile/steam/" + steamProfileID + "/overview"
}

var shortRankNames = []string{
	"U",
	"B I", "B II", "B III",
	"S I", "S II", "S III",
	"G I", "G II", "G III",
	"P I", "P II", "P III",
	"D I", "D II", "D III",
	"C I", "C II", "C III",
	"GC I", "GC II", "GC III",
	"SSL",
}

var divisionNames = []string{"I", "II", "III", "IV"}

// Season lookup is isolated from the authenticated game connection. It runs
// only during the existing peak synchronization, never on the rank request path.
const officialSeasonURL = "https://www.rocketleague.com/"
const officialPatchURL = "https://www.rocketleague.com/news/tag/patch-notes"

var seasonLookup struct {
	mu sync.Mutex
	number int
	candidate int
	checkedAt time.Time
	confirmedAt time.Time
}
var seasonHTTP = &http.Client{Timeout: 8 * time.Second}
var seasonHeading = regexp.MustCompile(`(?is)<h[23]\b[^>]*>(.*?)</h[23]>`)
var seasonTag = regexp.MustCompile(`(?s)<[^>]*>`)
var seasonTitle = regexp.MustCompile(`(?i)^Season\s+([0-9]{1,3})$`)
var seasonArticleLink = regexp.MustCompile(`(?i)href\s*=\s*["']((?:https://www\.rocketleague\.com)?/news/[a-z0-9-]+/?)["']`)
var seasonLive = regexp.MustCompile(`(?i)Season\s+([0-9]{1,3})(?:\s+Rocket Pass)?\s+(?:is now live|has arrived|is live|live)\b`)
var seasonLaunch = regexp.MustCompile(`(?i)Season\s+([0-9]{1,3})\s+(?:launches|starts|begins|kicks off)\s+(?:on\s+)?([A-Za-z]+\s+[0-9]{1,2},\s+[0-9]{4})`)

func officialSeasonPage(endpoint string) (string, error) {
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil { return "", err }
	req.Header.Set("Accept", "text/html")
	resp, err := seasonHTTP.Do(req)
	if err != nil { return "", err }
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK { return "", fmt.Errorf("season source HTTP %d", resp.StatusCode) }
	if resp.Request.URL.Hostname() != "www.rocketleague.com" && resp.Request.URL.Hostname() != "rocketleague.com" {
		return "", fmt.Errorf("unexpected season source")
	}
	const maxPage = 8 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxPage+1))
	if err != nil { return "", err }
	if len(body) > maxPage { return "", fmt.Errorf("season source too large") }
	return string(body), nil
}

func seasonText(raw string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(html.UnescapeString(seasonTag.ReplaceAllString(raw, " ")), "\u200b", "")), " ")
}

func homepageSeason(raw string) int {
	found := 0
	for _, heading := range seasonHeading.FindAllStringSubmatch(raw, -1) {
		match := seasonTitle.FindStringSubmatch(seasonText(heading[1]))
		if match == nil { continue }
		n, err := strconv.Atoi(match[1])
		if err != nil || n < 1 { continue }
		if found != 0 && found != n { return 0 }
		found = n
	}
	return found
}

// A date-only announcement cannot establish the exact start hour. Conservatively
// wait until that calendar date has ended in Pacific time (UTC-8 upper bound).
func confirmedSeasonLaunch(raw string, number int, now time.Time) bool {
	plain := seasonText(raw)
	for _, match := range seasonLive.FindAllStringSubmatch(plain, -1) {
		n, _ := strconv.Atoi(match[1]); if n == number { return true }
	}
	for _, match := range seasonLaunch.FindAllStringSubmatch(plain, -1) {
		n, _ := strconv.Atoi(match[1])
		if n != number { continue }
		date, err := time.Parse("January 2, 2006", match[2])
		if err != nil { date, err = time.Parse("Jan 2, 2006", match[2]) }
		if err == nil && !now.Before(date.Add(32*time.Hour)) { return true }
	}
	return false
}

// The official news and patch indexes may lag behind the season article.
// A verified live article is a lower bound, not a guess about future seasons.
const officialNewsURL = "https://www.rocketleague.com/news"
const confirmedSeason25URL = "https://www.rocketleague.com/news/rocket-league-season-25-celebrates-the-legends"
var seasonNumberInLink = regexp.MustCompile(`(?i)(?:season-|s)([0-9]{1,3})(?:-|/|$)`)

func seasonNumberFromLink(link string) int {
 m:=seasonNumberInLink.FindStringSubmatch(link);if m==nil{return 0};n,_:=strconv.Atoi(m[1]);return n
}
func detectOfficialSeason(now time.Time) (int, error) {
 return detectSeasonFromPages(now,officialSeasonPage)
}

// Explicitly verified by the dated December 14 announcement. The fallback
// expires at the start of the published final day (Pacific time), rather than
// assuming an exact rollover hour that the announcement does not specify.
func detectSeasonFromPages(now time.Time, page func(string)(string,error)) (int,error) {
 knownStart:=time.Date(2026,12,14,17,0,0,0,time.UTC) // Official v2.80 patch notes: 9 AM PT
 knownEnd:=time.Date(2027,3,18,7,0,0,0,time.UTC)
 best,candidate:=0,0
 if !now.Before(knownStart)&&now.Before(knownEnd){
  best=25
  // Verify the direct official article even if the news index is stale.
  // The known dated announcement remains a fallback for transient failures.
  if article,err:=page(confirmedSeason25URL);err==nil&&!confirmedSeasonLaunch(article,25,now){
   log.Printf("Season 25 announcement wording changed; retaining verified launch observation")
  }
 }
 if home,err:=page(officialSeasonURL);err==nil{
  candidate=homepageSeason(home)
  if candidate==24&&now.Before(knownStart){best=24}
 }
 seen:=make(map[string]bool)
 checked:=0
 for _,indexURL:=range []string{officialNewsURL,officialPatchURL}{
  index,err:=page(indexURL);if err!=nil{continue}
  for _,match:=range seasonArticleLink.FindAllStringSubmatch(index,-1){
   link:=match[1];n:=seasonNumberFromLink(link)
   if n<=best||n<24{continue}
   // Do not re-confirm an expired season from its historical announcement.
   if n<=25&&!now.Before(knownEnd){continue}
   if strings.HasPrefix(link,"/"){link="https://www.rocketleague.com"+link}
   if seen[link]{continue};seen[link]=true
   if n>candidate{candidate=n}
   if checked>=5{continue};checked++
   article,err:=page(link)
   if err==nil&&confirmedSeasonLaunch(article,n,now)&&n>best{best=n}
  }
 }
 if candidate>best{return candidate,fmt.Errorf("official launch not yet confirmed for season %d",candidate)}
 if best==0{return 0,fmt.Errorf("active season unavailable")}
 return best,nil
}

func currentSeason(now time.Time) string {
 if override:=strings.TrimSpace(os.Getenv("RL_SEASON"));override!=""{
  if strings.HasPrefix(strings.ToLower(override),"season "){return override};return "Season "+override
 }
 // Known official windows are evaluated against the snapshot timestamp, not
 // the time a browser last requested /season. Otherwise cached snapshots older
 // than that request can incorrectly be tagged Season unknown.
 s24Start:=time.Date(2026,9,23,16,0,0,0,time.UTC)
 s25Start:=time.Date(2026,12,14,17,0,0,0,time.UTC)
 s25End:=time.Date(2027,3,18,7,0,0,0,time.UTC)
 if !now.Before(s25Start.Add(-time.Hour))&&now.Before(s25Start){return "Season unknown"}
 if !now.Before(s24Start)&&now.Before(s25Start){return "Season 24"}
 if !now.Before(s25Start)&&now.Before(s25End){return "Season 25"}
 seasonLookup.mu.Lock()
 defer seasonLookup.mu.Unlock()
 interval:=6*time.Hour
 if seasonLookup.confirmedAt.IsZero(){interval=15*time.Minute}
 if seasonLookup.checkedAt.IsZero()||time.Since(seasonLookup.checkedAt)>=interval{
  seasonLookup.checkedAt=time.Now()
  number,err:=detectOfficialSeason(now)
  if number>0{seasonLookup.candidate=number}
  if err==nil&&number>=seasonLookup.number{seasonLookup.number=number;seasonLookup.confirmedAt=now}else{log.Printf("Official season verification unavailable: %v",err);seasonLookup.confirmedAt=time.Time{}}
 }
 if seasonLookup.number>0&&!seasonLookup.confirmedAt.IsZero()&&!now.Before(seasonLookup.confirmedAt){return fmt.Sprintf("Season %d",seasonLookup.number)}
 return "Season unknown"
}

type App struct {
 deviceAuthResult string
	stats statsCache
	mu           sync.Mutex
	egs          *rlapi.EGS
	rpc          *rlapi.PsyNetRPC
	device       *rlapi.DeviceAuthResponse
	refreshToken string
	accessToken  string
	accountID    string
	expiresAt    time.Time
	authState    string
	authError    string
	persistPending bool
	persistRetry time.Time
	authRetry time.Time
	authFailures int
	manualRequired bool
	deviceDeadline time.Time
	bridgeStatus string
	epicStatus string
	psyStatus string
}

// A snapshot is immutable once published. Both public endpoints share it.
type statsSnapshot struct {
	skills []rlapi.Skill
	rewards rlapi.RewardLevels
	response map[string]json.RawMessage
	fetchedAt time.Time
}

type statsCache struct {
	mu sync.Mutex
	snapshot *statsSnapshot
	inFlight chan struct{}
	retryAt time.Time
	failures int
	lastErr error
	peaks []HistoricalPeak
	peakChecked *statsSnapshot
	peakBusy bool
	peakRetryAt time.Time
	peakStatus string
}

func statsTTL() time.Duration {
	raw := strings.TrimSpace(os.Getenv("STATS_CACHE_TTL"))
	if raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 1 && n <= 300 {
			return time.Duration(n)*time.Second
		}
		if d, err := time.ParseDuration(raw); err == nil && d >= time.Second && d <= 5*time.Minute {
			return d
		}
	}
	return 15*time.Second
}

// Bound upstream retries during outages, while retaining the last verified snapshot.
func statsRecoveryDelay(failures int) time.Duration {
 switch {
 case failures<=1:return 15*time.Second
 case failures==2:return 30*time.Second
 default:return 60*time.Second
 }
}

func (a *App) fetchStatsSnapshot() (*statsSnapshot, error) {
	if _, _, err := rlapi.ParsePlayerID(rankPlayerID); rankPlayerID == "" || err != nil {
		return nil, fmt.Errorf("player ID missing or invalid")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.ensureAuthLocked(); err != nil { return nil, err }
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	started:=time.Now()
	result, err := a.rpc.GetCompetitiveSnapshot(ctx, rlapi.PlayerID(rankPlayerID))
	if err==nil && (result==nil || !completeCompetitiveSkills(result.Skills)) {err=fmt.Errorf("incomplete competitive skills")}
 dependencyResult("PsyNet player skill",started,err)
	if err != nil { return nil, err }
	raw, err := json.Marshal(result)
	if err != nil { return nil, err }
	var response map[string]json.RawMessage
	if err := json.Unmarshal(raw, &response); err != nil { return nil, err }
	return &statsSnapshot{skills: result.Skills, rewards: result.RewardLevels, response: response, fetchedAt: time.Now().UTC()}, nil
}

func (a *App) sharedStats(ctx context.Context) (*statsSnapshot, bool, error) {
	c := &a.stats
	for {
		c.mu.Lock()
		now := time.Now()
		if c.snapshot != nil && now.Sub(c.snapshot.fetchedAt) < statsTTL() {
			snapshot := c.snapshot
			c.mu.Unlock()
			return snapshot, false, nil
		}
		if now.Before(c.retryAt) {
			snapshot, err := c.snapshot, c.lastErr
			c.mu.Unlock()
			if snapshot != nil { return snapshot, true, nil }
			return nil, false, err
		}
		wait := c.inFlight
		if wait == nil {
			wait = make(chan struct{})
			c.inFlight = wait
			go func(done chan struct{}) {
				snapshot, err := a.fetchStatsSnapshot()
				c.mu.Lock()
				if err == nil {
					c.snapshot = snapshot
					c.retryAt = time.Time{}
					c.failures = 0
				} else {
					log.Print("Statistics refresh failed")
					if c.failures<3 {c.failures++}
					c.retryAt = time.Now().Add(statsRecoveryDelay(c.failures))
				}
				c.lastErr = err
				c.inFlight = nil
				close(done)
				c.mu.Unlock()
			}(wait)
		}
		c.mu.Unlock()
		select {
		case <-ctx.Done(): return nil, false, ctx.Err()
		case <-wait:
		}
	}
}

// Publish existing D1 records before doing season discovery or saving new peaks.
// A failed read/write remains retryable even for the same cached snapshot.
func (a *App) cachedPeaks(snapshot *statsSnapshot) ([]HistoricalPeak, string) {
	c := &a.stats
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.peakChecked != snapshot && !c.peakBusy && c.snapshot == snapshot && !time.Now().Before(c.peakRetryAt) {
		c.peakBusy = true
		c.peakStatus = "syncing"
		go func() {
			peaks, err := loadHistoricalPeaks(rankPlayerID)
			if err == nil {
				c.mu.Lock()
				c.peaks = peaks
				c.mu.Unlock()
			} else {
				log.Printf("Could not load historical peaks: %v", err)
			}
			// Season lookup must never delay publication of already saved records.
			saved, saveErr := saveHistoricalPeaks(rankPlayerID, snapshot.skills, snapshot.fetchedAt)
			if saveErr != nil {
				log.Printf("Could not save historical peaks: %v", saveErr)
			}
			if saved {
				updated, readErr := loadHistoricalPeaks(rankPlayerID)
				if readErr == nil {
					peaks, err = updated, nil
				} else {
					err = readErr
					log.Printf("Could not reload historical peaks: %v", readErr)
				}
			}
			c.mu.Lock()
			defer c.mu.Unlock()
			if err == nil { c.peaks = peaks }
			if err == nil && saveErr == nil {
				c.peakChecked = snapshot
				c.peakRetryAt = time.Time{}
				c.peakStatus = "ready"
			} else {
				c.peakRetryAt = time.Now().Add(15*time.Second)
				c.peakStatus = "unavailable"
			}
			c.peakBusy = false
		}()
	}
	if c.peaks == nil {
		status := c.peakStatus
		if status == "" { status = "syncing" }
		return []HistoricalPeak{}, status
	}
	return c.peaks, c.peakStatus
}

type HistoricalPeak struct {
	PlayerID        string  `json:"player_id"`
	PlaylistID      int     `json:"playlist_id"`
	PeakMMR         float64 `json:"peak_mmr"`
	Tier            int     `json:"tier"`
	Division        int     `json:"division"`
	Season          string  `json:"season"`
	FirstRecordedAt string  `json:"first_recorded_at"`
}

var bridgeClient = &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func bridge(method, token string) (output []byte, resultErr error) {
 start:=time.Now();defer func(){dependencyResult("Cloudflare auth bridge",start,resultErr)}()
	endpoint := os.Getenv("AUTH_BRIDGE_URL")
	secret := os.Getenv("AUTH_BRIDGE_SECRET")

	if endpoint == "" || secret == "" {
		return nil, fmt.Errorf("authentication bridge is not configured")
	}

	var body io.Reader
	if method == http.MethodPost {
		data, err := json.Marshal(map[string]string{"refresh_token": token})
		if err != nil {
			return nil, err
		}
		body = strings.NewReader(string(data))
	}

	req, err := http.NewRequest(method, endpoint, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := bridgeClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, 131073))
	if err != nil || len(data)>131072 { return nil, fmt.Errorf("invalid authentication response") }
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("bridge returned HTTP %d", resp.StatusCode)
	}
	return data, nil
}

func saveToken(token string) error {
	if strings.TrimSpace(token)=="" { return fmt.Errorf("empty credential") }
 data, err := bridge(http.MethodPost, token)
 if err != nil { return err }
 var ack struct{Success bool}
 if json.Unmarshal(data,&ack)!=nil || !ack.Success { return fmt.Errorf("credential persistence unconfirmed") }
 return nil
}

// peakBridge calls the authenticated /internal/peaks endpoint on the same
// Cloudflare Worker used by the authentication bridge.
func peakBridge(method, playerID string, payload interface{}) (output []byte, resultErr error) {
 start:=time.Now();defer func(){dependencyResult("Cloudflare peak bridge",start,resultErr)}()
	baseURL := strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"), "/")
	secret := os.Getenv("AUTH_BRIDGE_SECRET")
	if baseURL == "" || secret == "" {
		return nil, fmt.Errorf("peak bridge is not configured")
	}

	baseURL = strings.TrimSuffix(baseURL, "/internal/auth")
	endpoint := baseURL + "/internal/peaks"

	var body io.Reader
	if method == http.MethodGet {
		endpoint += "?player_id=" + url.QueryEscape(playerID)
	}
	if method == http.MethodPost {
		data, err := json.Marshal(payload)
		if err != nil {
			return nil, err
		}
		body = strings.NewReader(string(data))
	}

	req, err := http.NewRequest(method, endpoint, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := bridgeClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("peak bridge returned HTTP %d: %s", resp.StatusCode, string(data))
	}
	return data, nil
}

// Send all three main playlists in one Worker request, then retrieve their
// stored peaks. D1 only replaces a record when the new MMR is higher.
func saveHistoricalPeaks(playerID string, skills []rlapi.Skill, observedAt time.Time) (bool, error) {
	season := currentSeason(observedAt)
	records := make([]map[string]interface{}, 0, 3)

	for _, skill := range skills {
		if skill.Playlist != 10 && skill.Playlist != 11 && skill.Playlist != 13 {
			continue
		}
		if skill.Tier <= 0 {
			continue
		}

		mmr := skill.MMR*20 + 100
		if math.IsNaN(mmr) || math.IsInf(mmr, 0) || mmr < 0 || mmr > 5000 {
			continue
		}

		records = append(records, map[string]interface{}{
			"playlist_id": skill.Playlist,
			"mmr":         mmr,
			"tier":        skill.Tier,
			"division":    skill.Division,
			"season":      season,
		})
	}

	if len(records) == 0 { return false, nil }
	payload := map[string]interface{}{
		"player_id": playerID,
		"records": records,
	}
	_, err := peakBridge(http.MethodPost, playerID, payload)
	return err == nil, err
}

func loadHistoricalPeaks(playerID string) ([]HistoricalPeak, error) {
	data, err := peakBridge(http.MethodGet, playerID, nil)
	if err != nil { return nil, err }
	var response struct {
		Success bool             `json:"success"`
		Peaks []HistoricalPeak   `json:"peaks"`
	}
	if err := json.Unmarshal(data, &response); err != nil { return nil, err }
	if !response.Success { return nil, fmt.Errorf("peak bridge did not confirm success") }
	if response.Peaks == nil { response.Peaks = []HistoricalPeak{} }
	return response.Peaks, nil
}

func (a *App) connectLocked() error {
	if a.rpc != nil {
		a.rpc.Close()
		a.rpc = nil
	}

	psynet := rlapi.NewPsyNet()
	version := os.Getenv("RL_GAME_VERSION")
	feature := os.Getenv("RL_FEATURE_SET")
	secret := os.Getenv("RL_BUILD_SECRET")

	if version != "" || feature != "" || secret != "" {
		if version == "" || feature == "" || secret == "" {
			return fmt.Errorf("RL_GAME_VERSION, RL_FEATURE_SET and RL_BUILD_SECRET must all be configured together")
		}
		psynet.SetVersion(version, feature)
		psynet.SetBuildSecret(secret)
	}

	started:=time.Now()
	rpc, err := psynet.AuthPlayer(a.accessToken, a.accountID, "")
	dependencyResult("PsyNet login",started,err)
	if err != nil {
		return err
	}
	a.rpc = rpc
	return nil
}

// All token rotation, persistence and PsyNet connection changes are serialized
// by App.mu. Never replace a fresh in-memory token with an older D1 token.
func (a *App) installTokenLocked(token *rlapi.EOSTokenResponse) error {
	if token == nil || token.RefreshToken == "" || token.AccessToken == "" || token.AccountID == "" {
		return fmt.Errorf("Epic returned incomplete credentials")
	}
	if a.rpc != nil {
		a.rpc.Close()
		a.rpc = nil
	}
	a.refreshToken = token.RefreshToken
	a.accessToken = token.AccessToken
	a.accountID = token.AccountID
	a.expiresAt = time.Now().Add(time.Duration(token.ExpiresIn) * time.Second)
	if parsed, err := time.Parse(time.RFC3339, token.ExpiresAt); err == nil {
		a.expiresAt = parsed
	}
	a.epicStatus = "authenticated"
	a.manualRequired = false
	a.persistPending = true
	a.persistRetry = time.Time{}
	// Store in RAM before attempting the bridge. The current process remains
	// usable during D1 outages, although a restart before persistence is risky.
	a.persistLocked()
	return nil
}

func (a *App) persistLocked() {
	if !a.persistPending || time.Now().Before(a.persistRetry) {
		return
	}
	if err := saveToken(a.refreshToken); err != nil {
		a.bridgeStatus = "save_pending"
		a.persistRetry = time.Now().Add(15*time.Second)
		log.Println("Authentication bridge save failed; retaining latest token in memory")
		return
	}
	a.persistPending = false
	a.persistRetry = time.Time{}
	a.bridgeStatus = "saved"
}

func (a *App) authFailureLocked(stage string, err error) error {
	a.authFailures++
	delay := []time.Duration{5*time.Second, 15*time.Second, 30*time.Second, 60*time.Second}
	idx := a.authFailures-1
	if idx >= len(delay) { idx = len(delay)-1 }
	a.authRetry = time.Now().Add(delay[idx])
	a.authState = "recovering"
	a.authError = stage + " temporarily unavailable"
	if stage == "PsyNet" {
        cause := rlapi.PsyNetFailureCode(err)
        a.authError = "PsyNet temporarily unavailable: " + cause
        log.Printf("Authentication recovery: PsyNet failed; cause=%s; retry in %s", cause, delay[idx])
    } else {
        log.Printf("Authentication recovery: %s failed; retry in %s", stage, delay[idx])
    }
	return fmt.Errorf("%s: %w", stage, err)
}

func invalidRefresh(err error) bool {
	if err == nil { return false }
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "invalid_grant") ||
		strings.Contains(msg, "invalid_refresh_token") ||
		strings.Contains(msg, "refresh_token_not_found") ||
		strings.Contains(msg, "refresh_token_expired")
}

func (a *App) ensureAuthLocked() error {
	// Manual device authorization owns the token lifecycle until it finishes.
	if a.authState == "awaiting_authorization" && time.Now().After(a.deviceDeadline) {
		a.device = nil
		a.authState = "recovering"
	}
	if a.authState == "starting" || a.authState == "processing" || a.authState == "awaiting_authorization" {
		if a.rpc != nil && a.rpc.IsConnected() && time.Now().Before(a.expiresAt) { return nil }
		return fmt.Errorf("manual authorization in progress")
	}
	a.persistLocked()
	if a.manualRequired {
		return fmt.Errorf("manual Epic authorization required")
	}
	usable := a.rpc != nil && a.rpc.IsConnected() && time.Now().Before(a.expiresAt)
	if time.Now().Before(a.authRetry) {
		if usable { return nil }
		return fmt.Errorf("authentication recovery is waiting to retry")
	}
	if a.refreshToken == "" {
		data, err := bridge(http.MethodGet, "")
		if err != nil {
			a.bridgeStatus = "unavailable"
			return a.authFailureLocked("bridge read", err)
		}
		var saved struct { RefreshToken string `json:"refresh_token"` }
		if err := json.Unmarshal(data, &saved); err != nil {
			a.bridgeStatus = "invalid_response"
			return a.authFailureLocked("bridge read", err)
		}
		if saved.RefreshToken == "" {
			a.bridgeStatus = "no_token"
			a.manualRequired = true
			a.authState = "manual_required"
			a.authError = "No saved Epic credentials"
			return fmt.Errorf("manual Epic authorization required")
		}
		a.bridgeStatus = "loaded"
		a.refreshToken = saved.RefreshToken
	}
	if a.accessToken == "" || time.Until(a.expiresAt) < 5*time.Minute {
		started:=time.Now()
		token, err := a.egs.RefreshEOSToken(a.refreshToken)
		dependencyResult("Epic token refresh",started,err)
		if err != nil {
			a.epicStatus = "refresh_failed"
			if invalidRefresh(err) {
				a.manualRequired = true
				a.authState = "manual_required"
				a.authError = "Epic rejected the refresh token"
				return fmt.Errorf("manual Epic authorization required")
			}
			failure := a.authFailureLocked("Epic refresh", err)
			if usable { return nil }
			return failure
		}
		if err := a.installTokenLocked(token); err != nil {
			return a.authFailureLocked("Epic token", err)
		}
	}
	if a.rpc == nil || !a.rpc.IsConnected() {
		if err := a.connectLocked(); err != nil {
			a.psyStatus = "disconnected"
			return a.authFailureLocked("PsyNet", err)
		}
	}
	a.psyStatus = "connected"
	a.authState = "authenticated"
	a.authError = ""
	a.authFailures = 0
	a.authRetry = time.Time{}
	return nil
}

// The HTTP listener can start immediately; this worker restores and maintains
// authentication even without a visitor. It stops with the Render process.
func (a *App) maintainAuth() {
	ticker := time.NewTicker(5*time.Second)
	defer ticker.Stop()
	for {
		a.mu.Lock()
		_ = a.ensureAuthLocked()
		a.mu.Unlock()
		<-ticker.C
	}
}

func adminOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		expected := os.Getenv("WEBADMIN_PASSWORD")
		_, password, ok := r.BasicAuth()
		w.Header().Set("Cache-Control", "private, no-store")
        if site:=r.Header.Get("Sec-Fetch-Site");site=="cross-site" || site=="same-site" {
            http.Error(w, "Same-origin administration required", http.StatusForbidden)
            return
        }
        got,want:=sha256.Sum256([]byte(password)),sha256.Sum256([]byte(expected))
        if expected == "" || !ok || subtle.ConstantTimeCompare(got[:],want[:])!=1 {
			w.Header().Set("WWW-Authenticate", `Basic realm="Rocket League API"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		next(w, r)
	}
}

func writeJSON(w http.ResponseWriter, status int, value interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeText(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = fmt.Fprint(w, message)
}

func formatRank(skill rlapi.Skill) string {
	mmr := int(math.Round(skill.MMR*20 + 100))
	if skill.Tier < 0 || skill.Tier >= len(shortRankNames) {
		return fmt.Sprintf("Unknown | %d MMR | WS: %+d", mmr, skill.WinStreak)
	}
	rank := shortRankNames[skill.Tier]
	if skill.Tier == 0 || skill.Tier == 22 {
		return fmt.Sprintf("%s | %d MMR | WS: %+d", rank, mmr, skill.WinStreak)
	}
	if skill.Division < 0 || skill.Division >= len(divisionNames) {
		return fmt.Sprintf("%s | %d MMR | WS: %+d", rank, mmr, skill.WinStreak)
	}
	return fmt.Sprintf("%s Div %s | %d MMR | WS: %+d", rank, divisionNames[skill.Division], mmr, skill.WinStreak)
}

// ---------------------------------------------------------------------------
// Theme secret-key validation
// ---------------------------------------------------------------------------

const (
	unlockWindow    = 10 * time.Minute // how long a failed attempt counts
	unlockMaxPerIP  = 5                // failed attempts allowed per client in the window
	unlockMaxGlobal = 40               // failed attempts allowed overall (backstop if IP headers are spoofed)
)

type unlockLimiter struct {
	mu     sync.Mutex
	perIP  map[string][]time.Time
	global []time.Time
}

func newUnlockLimiter() *unlockLimiter {
	return &unlockLimiter{perIP: make(map[string][]time.Time)}
}

func pruneAttempts(list []time.Time, now time.Time) []time.Time {
	cut := 0
	for cut < len(list) && now.Sub(list[cut]) >= unlockWindow {
		cut++
	}
	return list[cut:]
}

// wait returns how long the client must wait before trying again (0 = allowed).
func (l *unlockLimiter) wait(ip string, now time.Time) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()

	l.global = pruneAttempts(l.global, now)
	attempts := pruneAttempts(l.perIP[ip], now)
	if len(attempts) == 0 {
		delete(l.perIP, ip)
	} else {
		l.perIP[ip] = attempts
	}

	var wait time.Duration
	if len(attempts) >= unlockMaxPerIP {
		wait = unlockWindow - now.Sub(attempts[0])
	}
	if len(l.global) >= unlockMaxGlobal {
		if w := unlockWindow - now.Sub(l.global[0]); w > wait {
			wait = w
		}
	}
	return wait
}

func (l *unlockLimiter) fail(ip string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.perIP) > 10000 { // memory guard
		l.perIP = make(map[string][]time.Time)
	}
	l.perIP[ip] = append(l.perIP[ip], now)
	l.global = append(l.global, now)
}

func (l *unlockLimiter) reset(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.perIP, ip)
}

// clientIP prefers the proxy headers set by Cloudflare / the hosting platform.
// Those headers can be spoofed when the app is reached directly, which is why
// the limiter also has a global cap.
func clientIP(r *http.Request) string {
	if v := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); v != "" {
		return v
	}
	if v := r.Header.Get("X-Forwarded-For"); v != "" {
		return strings.TrimSpace(strings.Split(v, ",")[0])
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// Each secret key unlocks one hidden theme.
var themeKeys = []struct{ Theme, Env string }{
	{"kaoruko", "THEME_SECRET_CODE"},
	{"naruto", "THEME_SECRET_CODE_NARUTO"},
	{"purple", "THEME_SECRET_CODE_PURPLE"},
}

// themeResetBridge stores revocation generations outside the Render process.
func themeResetBridge(method, theme string) ([]byte,error) {
 base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
 secret:=os.Getenv("AUTH_BRIDGE_SECRET")
 if base==""||secret=="" {return nil,fmt.Errorf("theme reset bridge not configured")}
 var body io.Reader
 if method==http.MethodPost {data,_:=json.Marshal(map[string]string{"theme":theme});body=strings.NewReader(string(data))}
 req,err:=http.NewRequest(method,base+"/internal/theme-resets",body);if err!=nil{return nil,err}
 req.Header.Set("Authorization","Bearer "+secret);req.Header.Set("Content-Type","application/json")
 resp,err:=bridgeClient.Do(req);if err!=nil{return nil,err};defer resp.Body.Close()
 if resp.StatusCode!=200{return nil,fmt.Errorf("theme reset bridge HTTP %d",resp.StatusCode)}
 return io.ReadAll(io.LimitReader(resp.Body,4096))
}
func themeResetResponse(w http.ResponseWriter,method,theme string){
 w.Header().Set("Cache-Control","no-store")
 data,err:=themeResetBridge(method,theme)
 if err!=nil{log.Printf("Theme reset bridge failed: %v",err);message:="Theme reset storage unavailable";if method==http.MethodPost&&strings.HasPrefix(err.Error(),"theme reset bridge HTTP "){message=err.Error()};writeJSON(w,503,map[string]string{"error":message});return}
 w.Header().Set("Content-Type","application/json");_,_=w.Write(data)
}

// themeUnlockHandler checks the submitted key against the keys in the
// environment (THEME_SECRET_CODE, THEME_SECRET_CODE_NARUTO and THEME_SECRET_CODE_PURPLE).
// The secret never appears in the page or in any response.
func themeUnlockHandler(limiter *unlockLimiter) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		configured := 0
		for _, k := range themeKeys {
			if strings.TrimSpace(os.Getenv(k.Env)) != "" {
				configured++
			}
		}
		if configured == 0 {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Theme unlock is not configured"})
			return
		}

		ip := clientIP(r)
		if wait := limiter.wait(ip, time.Now()); wait > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Too many attempts"})
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		var body struct {
			Code string `json:"code"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid request"})
			return
		}

		// Hash both values so the comparison is constant-time and length-independent.
		given := sha256.Sum256([]byte(strings.TrimSpace(body.Code)))
		matched := ""
		for _, k := range themeKeys { // always checks every key, no early exit
			secret := strings.TrimSpace(os.Getenv(k.Env))
			if secret == "" {
				continue
			}
			wanted := sha256.Sum256([]byte(secret))
			if subtle.ConstantTimeCompare(given[:], wanted[:]) == 1 && matched == "" {
				matched = k.Theme
			}
		}
		if matched == "" {
			limiter.fail(ip, time.Now())
			time.Sleep(300 * time.Millisecond) // slows down guessing
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Incorrect secret key"})
			return
		}

		limiter.reset(ip)
		data,err:=themeResetBridge(http.MethodGet,"")
        if err!=nil{writeJSON(w,503,map[string]string{"error":"Theme reset storage unavailable"});return}
        var state struct{Epochs map[string]int `json:"epochs"`}
        if json.Unmarshal(data,&state)!=nil||state.Epochs==nil{writeJSON(w,503,map[string]string{"error":"Theme reset storage unavailable"});return}
        writeJSON(w,http.StatusOK,map[string]interface{}{"ok":true,"theme":matched,"epoch":state.Epochs[matched]})
	}
}

// ---------------------------------------------------------------------------
// Steam profile (display name + avatar for the dashboard header)
// ---------------------------------------------------------------------------

const (
	steamProfileID       = "76561198841328944"
	defaultProfileName   = "SQQP JR."
	defaultProfileAvatar = "https://avatars.fastly.steamstatic.com/0ff7d5dfc5c1241a2ba30e49a36cfcc87426a366_full.jpg"
)

type profileInfo struct {
	Name   string `json:"name"`
	Avatar string `json:"avatar"`
}

var (
	profileMu      sync.Mutex
	profileCache   = profileInfo{Name: defaultProfileName, Avatar: defaultProfileAvatar}
	profileFetched time.Time
	steamClient    = &http.Client{Timeout: 8 * time.Second}
)

func fetchSteamProfile() (profileInfo, error) {
	resp, err := steamClient.Get("https://steamcommunity.com/profiles/" + steamProfileID + "/?xml=1")
	if err != nil {
		return profileInfo{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return profileInfo{}, fmt.Errorf("steam returned HTTP %d", resp.StatusCode)
	}

	var doc struct {
		Name   string `xml:"steamID"`
		Avatar string `xml:"avatarFull"`
	}
	if err := xml.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&doc); err != nil {
		return profileInfo{}, err
	}

	name := strings.TrimSpace(doc.Name)
	avatar := strings.TrimSpace(doc.Avatar)
	if name == "" {
		return profileInfo{}, fmt.Errorf("steam profile has no name (is it public?)")
	}
	if u, err := url.Parse(avatar); err != nil || u.Scheme != "https" || !strings.HasSuffix(u.Hostname(), ".steamstatic.com") {
		avatar = defaultProfileAvatar
	}
	return profileInfo{Name: name, Avatar: avatar}, nil
}

// playerProfileHandler always answers 200 with usable data: live Steam values
// when available (cached 30 min), otherwise the last good / default values.
func playerProfileHandler(w http.ResponseWriter, r *http.Request) {
	profileMu.Lock()
	defer profileMu.Unlock()

	if time.Since(profileFetched) > 30*time.Minute {
		if info, err := fetchSteamProfile(); err == nil {
			profileCache = info
			profileFetched = time.Now()
		} else {
			log.Printf("Could not refresh Steam profile: %v", err)
			profileFetched = time.Now().Add(-25 * time.Minute) // retry in ~5 minutes
		}
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(profileCache)
}

// assetsHandler serves ./assets without directory listings.
func assetsHandler() http.Handler {
	files := http.StripPrefix("/assets/", http.FileServer(http.Dir("./assets")))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=3600")
		files.ServeHTTP(w, r)
	})
}

// Twitch status is independent of game auth. Unknown is not offline.
var twitchLiveCache struct {
 mu sync.Mutex
 expires, confirmed, tokenExpires time.Time
 live bool
 token string
}
var twitchStatusClient = &http.Client{Timeout: 5*time.Second}
var twitchUptimePattern = regexp.MustCompile(`(?i)^[0-9]+ (?:days?|hours?|minutes?|seconds?)(?:,? [0-9]+ (?:days?|hours?|minutes?|seconds?))*$`)

func twitchHelixStatus(ctx context.Context, id, secret string) (bool, error) {
 if twitchLiveCache.token == "" || time.Now().After(twitchLiveCache.tokenExpires) {
  form := url.Values{"client_id":{id},"client_secret":{secret},"grant_type":{"client_credentials"}}
  req, err := http.NewRequestWithContext(ctx,http.MethodPost,"https://id.twitch.tv/oauth2/token",strings.NewReader(form.Encode()))
  if err != nil { return false, err }
  req.Header.Set("Content-Type","application/x-www-form-urlencoded")
  resp, err := twitchStatusClient.Do(req)
  if err != nil { return false, err }
  defer resp.Body.Close()
  var token struct { AccessToken string `json:"access_token"`; ExpiresIn int `json:"expires_in"` }
  if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body,16384)).Decode(&token)!=nil || token.AccessToken=="" || token.ExpiresIn<=0 { return false,fmt.Errorf("Twitch token unavailable") }
  twitchLiveCache.token=token.AccessToken
  twitchLiveCache.tokenExpires=time.Now().Add(time.Duration(token.ExpiresIn)*time.Second-time.Minute)
 }
 req,err:=http.NewRequestWithContext(ctx,http.MethodGet,"https://api.twitch.tv/helix/streams?user_login=il3mrr",nil)
 if err!=nil{return false,err}
 req.Header.Set("Client-Id",id)
 req.Header.Set("Authorization","Bearer "+twitchLiveCache.token)
 resp,err:=twitchStatusClient.Do(req)
 if err!=nil{return false,err}
 defer resp.Body.Close()
 if resp.StatusCode==401{twitchLiveCache.token=""}
 var result struct { Data []struct { Type string `json:"type"` } `json:"data"` }
 if resp.StatusCode!=200||json.NewDecoder(io.LimitReader(resp.Body,65536)).Decode(&result)!=nil||result.Data==nil{return false,fmt.Errorf("Twitch status unavailable")}
 return len(result.Data)>0&&result.Data[0].Type=="live",nil
}
func twitchFallbackStatus(ctx context.Context)(bool,error){
 req,err:=http.NewRequestWithContext(ctx,http.MethodGet,"https://decapi.me/twitch/uptime/il3mrr",nil)
 if err!=nil{return false,err}
 resp,err:=twitchStatusClient.Do(req)
 if err!=nil{return false,err}
 defer resp.Body.Close()
 body,err:=io.ReadAll(io.LimitReader(resp.Body,1024))
 if resp.StatusCode!=200||err!=nil{return false,fmt.Errorf("Twitch fallback unavailable")}
 value:=strings.TrimSpace(string(body))
 if twitchUptimePattern.MatchString(value){return true,nil}
 if strings.EqualFold(value,"il3mrr is offline")||strings.EqualFold(value,"il3mrr is offline."){return false,nil}
 return false,fmt.Errorf("Unrecognized Twitch status")
}
func twitchLiveHandler(w http.ResponseWriter,r *http.Request){
 twitchLiveCache.mu.Lock()
 if time.Now().After(twitchLiveCache.expires){
  ctx,cancel:=context.WithTimeout(r.Context(),6*time.Second)
  id,secret:=os.Getenv("TWITCH_CLIENT_ID"),os.Getenv("TWITCH_CLIENT_SECRET")
  var live bool
  var err error
  if id!=""&&secret!=""{live,err=twitchHelixStatus(ctx,id,secret)}else{live,err=twitchFallbackStatus(ctx)}
  cancel()
  if err==nil{
   twitchLiveCache.live=live
   twitchLiveCache.confirmed=time.Now()
   twitchLiveCache.expires=time.Now().Add(30*time.Second)
  }else{
   twitchLiveCache.expires=time.Now().Add(10*time.Second)
   log.Print("Twitch status lookup unavailable; retaining last confirmed state")
  }
 }
 known:=!twitchLiveCache.confirmed.IsZero()&&time.Since(twitchLiveCache.confirmed)<5*time.Minute
 live:=known&&twitchLiveCache.live
 twitchLiveCache.mu.Unlock()
 w.Header().Set("Cache-Control","no-store")
 writeJSON(w,http.StatusOK,map[string]bool{"live":live,"known":known,"preview":twitchLivePreviewActive(time.Now())})
}

// History pages contain repeated field names and compress efficiently. Keep
// small responses uncompressed and limit concurrent compression CPU usage.
var historyCompressionSlots = make(chan struct{}, 2)
func acceptsHistoryGzip(value string) bool {
 for _,part:=range strings.Split(value,","){
  fields:=strings.Split(part,";")
  if !strings.EqualFold(strings.TrimSpace(fields[0]),"gzip"){continue}
  quality:=1.0
  for _,field:=range fields[1:]{
   k,v,ok:=strings.Cut(strings.TrimSpace(field),"=")
   if ok&&strings.EqualFold(strings.TrimSpace(k),"q"){
    n,err:=strconv.ParseFloat(strings.TrimSpace(v),64)
    if err!=nil||n<0||n>1{return false};quality=n
   }
  }
  return quality>0
 }
 return false
}
func writeHistoryResponse(w http.ResponseWriter,r *http.Request,data []byte){
 w.Header().Set("Content-Type","application/json")
 w.Header().Set("Cache-Control","no-store")
 w.Header().Add("Vary","Accept-Encoding")
 if len(data)>=4096&&acceptsHistoryGzip(r.Header.Get("Accept-Encoding")){
  select{
  case historyCompressionSlots<-struct{}{}:
   defer func(){<-historyCompressionSlots}()
   gz,err:=gzip.NewWriterLevel(w,gzip.BestSpeed)
   if err==nil{
    w.Header().Set("Content-Encoding","gzip")
    _,_=gz.Write(data);_=gz.Close();return
   }
  default:
  }
 }
 _,_=w.Write(data)
}

func historyBridge(method string, payload interface{}) (output []byte, resultErr error) {
 start:=time.Now();defer func(){dependencyResult("Cloudflare history bridge",start,resultErr)}()
 base := strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"), "/"), "/internal/auth")
 secret := os.Getenv("AUTH_BRIDGE_SECRET")
 if base == "" || secret == "" { return nil, fmt.Errorf("history bridge not configured") }
 endpoint := base + "/internal/history"
 var body io.Reader
 if method == http.MethodGet { endpoint += "?player_id=" + url.QueryEscape(rankPlayerID); if cursor,ok:=payload.(string);ok {endpoint+="&cursor="+url.QueryEscape(cursor)}; if query,ok:=payload.(url.Values);ok {endpoint+="&"+query.Encode()} } else {
  data, err := json.Marshal(payload); if err != nil { return nil, err }; body = strings.NewReader(string(data))
 }
 req, err := http.NewRequest(method, endpoint, body); if err != nil { return nil, err }
 req.Header.Set("Authorization", "Bearer "+secret)
 req.Header.Set("Content-Type", "application/json")
 resp, err := bridgeClient.Do(req); if err != nil { return nil, err }; defer resp.Body.Close()
 if resp.StatusCode != http.StatusOK { return nil, fmt.Errorf("history bridge HTTP %d", resp.StatusCode) }
 data, err := io.ReadAll(io.LimitReader(resp.Body, (4<<20)+1))
 if err!=nil || len(data)>4<<20 || !json.Valid(data) {return nil,fmt.Errorf("invalid history bridge response")}
 return data,nil
}


// Beta telemetry: bounded route aggregates, no request URLs, credentials,
// account identifiers, client IPs or bodies. All counters reset on restart.
var perfStarted = time.Now()
type dependencySample struct {Count uint64 `json:"count"`; Failures uint64 `json:"failures"`; LastMS float64 `json:"last_ms"`; LastOK bool `json:"last_ok"`; At time.Time `json:"at"`}
var dependencyState=struct{sync.Mutex; values map[string]dependencySample}{values:make(map[string]dependencySample)}
func dependencyResult(name string,start time.Time,err error){
 dependencyState.Lock();defer dependencyState.Unlock()
 v:=dependencyState.values[name];v.Count++;if err!=nil{v.Failures++};v.LastMS=float64(time.Since(start))/float64(time.Millisecond);v.LastOK=err==nil;v.At=time.Now().UTC();dependencyState.values[name]=v
}
func dependencySnapshot() map[string]dependencySample{
 dependencyState.Lock();defer dependencyState.Unlock()
 result:=make(map[string]dependencySample,len(dependencyState.values));for k,v:=range dependencyState.values{result[k]=v};return result
}
var debugSessions = struct {
 sync.Mutex
 tokens map[[32]byte]time.Time
 failures int
 retryAt time.Time
}{tokens:make(map[[32]byte]time.Time)}
func debugConfigured() bool {return os.Getenv("DEBUG_USERNAME")!="" && os.Getenv("DEBUG_PASSWORD")!=""}
func debugAuthorized(r *http.Request) bool {
 if !debugConfigured(){return false}
 c,err:=r.Cookie("__Host-rl_debug");if err!=nil{return false}
 hash:=sha256.Sum256([]byte(c.Value))
 debugSessions.Lock();defer debugSessions.Unlock()
 expiry,ok:=debugSessions.tokens[hash]
 return ok && time.Now().Before(expiry)
}
func ownerDashboardOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !debugAuthorized(r) {
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Owner sign-in required"})
			return
		}
		next(w, r)
	}
}

func debugSameOrigin(r *http.Request) bool {
 u,err:=url.Parse(r.Header.Get("Origin"))
 return err==nil && u.Scheme=="https" && strings.EqualFold(u.Host,r.Host)
}
func debugLogin(w http.ResponseWriter,r *http.Request){
 if !debugSameOrigin(r){writeJSON(w,403,map[string]string{"error":"Same-origin HTTPS required"});return}
 if !debugConfigured(){writeJSON(w,503,map[string]string{"error":"Set DEBUG_USERNAME and DEBUG_PASSWORD on Render"});return}
 r.Body=http.MaxBytesReader(w,r.Body,4096)
 var input struct{Username string;Password string}
 if json.NewDecoder(r.Body).Decode(&input)!=nil{writeJSON(w,400,map[string]string{"error":"Invalid login"});return}
 debugSessions.Lock();defer debugSessions.Unlock()
 now:=time.Now()
 if !now.Before(debugSessions.retryAt){debugSessions.failures=0;debugSessions.retryAt=now.Add(5*time.Minute)}
 if debugSessions.failures>=12{w.Header().Set("Retry-After","300");writeJSON(w,429,map[string]string{"error":"Too many attempts. Try again later."});return}
 uh,ph:=sha256.Sum256([]byte(os.Getenv("DEBUG_USERNAME"))),sha256.Sum256([]byte(os.Getenv("DEBUG_PASSWORD")))
 iu,ip:=sha256.Sum256([]byte(input.Username)),sha256.Sum256([]byte(input.Password))
 if subtle.ConstantTimeCompare(uh[:],iu[:]) & subtle.ConstantTimeCompare(ph[:],ip[:]) !=1{debugSessions.failures++;writeJSON(w,401,map[string]string{"error":"Invalid credentials"});return}
 debugSessions.failures=0
 for key,expiry:=range debugSessions.tokens{if !now.Before(expiry){delete(debugSessions.tokens,key)}}
 if len(debugSessions.tokens)>=32{for key:=range debugSessions.tokens{delete(debugSessions.tokens,key);break}}
 nonce:=make([]byte,32);if _,err:=rand.Read(nonce);err!=nil{writeJSON(w,500,map[string]string{"error":"Session creation failed"});return}
 token:=base64.RawURLEncoding.EncodeToString(nonce);expiry:=now.Add(8*time.Hour)
 debugSessions.tokens[sha256.Sum256([]byte(token))]=expiry
 http.SetCookie(w,&http.Cookie{Name:"__Host-rl_debug",Value:token,Path:"/",Secure:true,HttpOnly:true,SameSite:http.SameSiteStrictMode,Expires:expiry,MaxAge:28800})
 writeJSON(w,200,map[string]bool{"authenticated":true})
}
func debugLogout(w http.ResponseWriter,r *http.Request){
 if !debugSameOrigin(r){writeJSON(w,403,map[string]string{"error":"Same-origin HTTPS required"});return}
 if c,err:=r.Cookie("__Host-rl_debug");err==nil{debugSessions.Lock();delete(debugSessions.tokens,sha256.Sum256([]byte(c.Value)));debugSessions.Unlock()}
 http.SetCookie(w,&http.Cookie{Name:"__Host-rl_debug",Value:"",Path:"/",Secure:true,HttpOnly:true,SameSite:http.SameSiteStrictMode,MaxAge:-1})
 writeJSON(w,200,map[string]bool{"authenticated":false})
}

type perfRoute struct {
 Count uint64
 Failures uint64
 ClientErrors uint64
 Bytes uint64
 TotalMS float64
 MaxMS float64
 Recent [128]float64
}
var perfState = struct {
 sync.Mutex
 active int
 routes map[string]*perfRoute
}{routes:make(map[string]*perfRoute)}
type perfWriter struct { http.ResponseWriter; status int; bytes uint64; started time.Time }
func (w *perfWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *perfWriter) WriteHeader(status int) {
 if w.status!=0 {return}
 w.status=status
 w.Header().Add("Server-Timing",fmt.Sprintf("app;dur=%.2f",float64(time.Since(w.started))/float64(time.Millisecond)))
 w.ResponseWriter.WriteHeader(status)
}
func (w *perfWriter) Write(p []byte)(int,error) {
 if w.status==0 {w.WriteHeader(http.StatusOK)}
 n,err:=w.ResponseWriter.Write(p);w.bytes+=uint64(n);return n,err
}
func perfRouteName(path string) string {
 switch path {
 case "/", "/stats": return "Dashboard HTML"
 case "/get-skills": return "Skills API"
 case "/get-rank": return "Rank API"
 case "/mmr-history": return "History API"
 case "/internal/collect-mmr": return "History collector"
 case "/player-profile": return "Profile API"
 case "/twitch-live": return "Twitch status"
 case "/health": return "Health"
 case "/unlock-theme": return "Theme unlock"
 }
 if strings.HasPrefix(path,"/static/"){return "Frontend files"}
 if strings.HasPrefix(path,"/assets/"){return "Artwork"}
 if strings.HasPrefix(path,"/badges/"){return "Badges"}
 if strings.HasPrefix(path,"/auth/"){return "Authentication"}
 return "Other"
}
func perfMiddleware(next http.Handler) http.Handler {
 return http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  w.Header().Set("X-Content-Type-Options","nosniff")
  w.Header().Set("Referrer-Policy","strict-origin-when-cross-origin")
  w.Header().Set("Content-Security-Policy","base-uri 'self'; object-src 'none'; frame-ancestors 'self'")
  if strings.HasPrefix(r.URL.Path,"/internal/") || strings.HasPrefix(r.URL.Path,"/debug/") {w.Header().Set("Cache-Control","private, no-store")}
  if strings.HasPrefix(r.URL.Path,"/debug/") {next.ServeHTTP(w,r);return}
  start:=time.Now();pw:=&perfWriter{ResponseWriter:w,started:start}
  perfState.Lock();perfState.active++;perfState.Unlock()
  defer func(){
   elapsed:=float64(time.Since(start))/float64(time.Millisecond)
   perfState.Lock();defer perfState.Unlock();perfState.active--
   key:=perfRouteName(r.URL.Path);m:=perfState.routes[key];if m==nil {m=&perfRoute{};perfState.routes[key]=m}
   m.Recent[m.Count%128]=elapsed;m.Count++;m.TotalMS+=elapsed;m.Bytes+=pw.bytes
   if elapsed>m.MaxMS {m.MaxMS=elapsed}
   if pw.status>=500 {m.Failures++} else if pw.status>=400 {m.ClientErrors++}
  }()
  next.ServeHTTP(pw,r)
 })
}
func perfSnapshot(a *App) map[string]interface{} {
 var memory runtime.MemStats
 runtime.ReadMemStats(&memory)
 sample:=[]metrics.Sample{{Name:"/cpu/classes/total:cpu-seconds"},{Name:"/cpu/classes/idle:cpu-seconds"}}
 metrics.Read(sample)
 var cpu,capacity interface{}
 if sample[0].Value.Kind()==metrics.KindFloat64 && sample[1].Value.Kind()==metrics.KindFloat64 {
  total:=sample[0].Value.Float64();idle:=sample[1].Value.Float64();cpu=total-idle;capacity=total
 }
 routes:=make([]map[string]interface{},0)
 perfState.Lock();active:=perfState.active
 var count,failures,bytes uint64
 for name,m:=range perfState.routes {
  n:=int(m.Count);if n>len(m.Recent){n=len(m.Recent)}
  values:=append([]float64(nil),m.Recent[:n]...);sort.Float64s(values)
  p95:=0.0;if n>0 {p95=values[int(math.Ceil(float64(n)*.95))-1]}
  routes=append(routes,map[string]interface{}{"route":name,"requests":m.Count,"server_errors":m.Failures,"client_errors":m.ClientErrors,"bytes":m.Bytes,"avg_ms":m.TotalMS/float64(m.Count),"p95_ms":p95,"max_ms":m.MaxMS,"window_samples":n})
  count+=m.Count;failures+=m.Failures;bytes+=m.Bytes
 }
 perfState.Unlock()
 sort.Slice(routes,func(i,j int)bool{return routes[i]["route"].(string)<routes[j]["route"].(string)})
 cache:=map[string]interface{}{"ttl_seconds":statsTTL().Seconds(),"available":false}
 if a.stats.mu.TryLock(){
  if a.stats.snapshot!=nil {cache["available"]=true;cache["age_seconds"]=time.Since(a.stats.snapshot.fetchedAt).Seconds()}
  cache["refreshing"]=a.stats.inFlight!=nil;cache["last_refresh_failed"]=a.stats.lastErr!=nil;cache["failure_backoff_level"]=a.stats.failures;if !a.stats.retryAt.IsZero(){cache["next_retry_at"]=a.stats.retryAt.UTC()}
  cache["peak_syncing"]=a.stats.peakBusy;cache["peak_status"]=a.stats.peakStatus
  a.stats.mu.Unlock()
 }else{cache["busy"]=true}
 var connected interface{}
 var auth map[string]interface{}
 if a.mu.TryLock(){
  connected=a.rpc!=nil && a.rpc.IsConnected() && time.Now().Before(a.expiresAt)
  auth=map[string]interface{}{"epic":a.epicStatus,"bridge":a.bridgeStatus,"manual_required":a.manualRequired,"save_pending":a.persistPending}
  a.mu.Unlock()
 }
 return map[string]interface{}{"beta":true,"dependencies":dependencySnapshot(),"revision":os.Getenv("RENDER_GIT_COMMIT"),"sampled_at":time.Now().UTC(),"uptime_seconds":time.Since(perfStarted).Seconds(),"requests":count,"server_errors":failures,"bytes":bytes,"in_flight":active,"routes":routes,"go_version":runtime.Version(),"logical_cpus":runtime.NumCPU(),"gomaxprocs":runtime.GOMAXPROCS(0),"goroutines":runtime.NumGoroutine(),"heap_bytes":memory.HeapAlloc,"heap_reserved_bytes":memory.HeapSys,"runtime_sys_bytes":memory.Sys,"gc_cycles":memory.NumGC,"gc_pause_total_ms":float64(memory.PauseTotalNs)/1e6,"go_cpu_seconds":cpu,"go_capacity_seconds":capacity,"game_connected":connected,"auth":auth,"cache":cache}
}

// dashboardVisitorMode keeps owner authentication exclusive to diagnostic routes.
// The public site and read-only stats endpoints remain accessible to visitors.
func dashboardVisitorMode(path string, debugRequested, authorized bool) (className string, requiresLogin bool) {
 debugTest := path == "/debug/test"
 debugEntry := path == "/debug" || debugRequested
 if !authorized && (debugTest || debugEntry) {
  return "debug-entry login-required", true
 }
 if debugTest { return "debug-test", false }
 if debugEntry { return "debug-entry debug-authorized", false }
 return "", false
}

func main() {
	app := &App{
		egs:       rlapi.NewEGS(),
		authState: "not_authenticated",
	}
	go app.maintainAuth()

	limiter := newUnlockLimiter()
	mux := http.NewServeMux()
	if err := registerBeta(mux); err != nil {
		log.Printf("Dark Crimson beta unavailable: %v", err)
		unavailable := func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "Beta temporarily unavailable", http.StatusServiceUnavailable)
		}
		mux.HandleFunc("GET /beta", unavailable)
		mux.HandleFunc("GET /beta/", unavailable)
	}

	staticFS, err := fs.Sub(dashboardFiles, "web")
	if err != nil {
		log.Fatal(err)
	}
	staticHandler := http.FileServer(http.FS(staticFS))
 assetVersions:=make(map[string]string)
	mux.Handle("GET /static/", http.StripPrefix("/static/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Never return new bytes under a previous build's immutable key.
        if expected,ok:=assetVersions[r.URL.Path];ok && r.URL.Query().Has("v") && r.URL.Query().Get("v")!=expected {
            w.Header().Set("Cache-Control","no-store")
            http.Error(w,"Asset revision unavailable. Reload the dashboard.",http.StatusConflict)
            return
        }
		w.Header().Set("Cache-Control", "public, max-age=3600")
		staticHandler.ServeHTTP(w, r)
	})))

	dashboardHTML, err := dashboardFiles.ReadFile("web/index.html")
	if err != nil {
		log.Fatal(err)
	}
	// Content-derived URLs ensure every deployed frontend revision gets a new
	// cache key, while unchanged assets can still be served from browser cache.
	versionedHTML := string(dashboardHTML)
	for _, name := range []string{"style.css", "app.js", "rl-shield.webp", "rl-shield-padded.svg", "pwa.js"} {
		data, err := dashboardFiles.ReadFile("web/" + name)
		if err != nil {
			log.Fatal(err)
		}
		sum := sha256.Sum256(data)
		assetVersions[name]=fmt.Sprintf("%x",sum[:12])
  path := "/static/" + name
		versionedHTML = strings.ReplaceAll(versionedHTML, path, fmt.Sprintf("%s?v=%x", path, sum[:12]))
	}
	// The sign-in response omits the dashboard markup and its asset references.
	beforeMain, mainAndAfter, foundMain := strings.Cut(versionedHTML, "<main>")
	_, afterMain, foundEnd := strings.Cut(mainAndAfter, "</main>")
	if !foundMain || !foundEnd {
		log.Fatal("dashboard template is missing <main>")
	}
	loginHTML := beforeMain + afterMain
	dashboardHandler := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=UTF-8")
		w.Header().Set("Cache-Control", "no-store, max-age=0")
		className, requiresLogin := dashboardVisitorMode(r.URL.Path, r.URL.Query().Get("debug") == "1", debugAuthorized(r))
		page := versionedHTML
		if requiresLogin {
			page = strings.Replace(loginHTML, `aria-label="Owner debug login" hidden`, `aria-label="Owner debug login"`, 1)
			message := "Sign in with your owner credentials."
			if !debugConfigured() {
				message = "Owner sign-in is unavailable. Configure DEBUG_USERNAME and DEBUG_PASSWORD."
			}
			page = strings.Replace(page, `<p id="perfLoginStatus" role="status"></p>`, `<p id="perfLoginStatus" role="status">`+message+`</p>`, 1)
		}
		if className == "debug-test" && r.URL.Query().Get("safe") == "1" {
			className += " debug-safe"
		}
		if className != "" {
			page = strings.Replace(page, `<html lang="en">`, `<html lang="en" class="`+className+`">`, 1)
		}
		if r.URL.Path=="/"||r.URL.Path=="/stats"{page=pwaPageHead(page,r.URL.Query().Get("icon"))}
		_, _ = io.WriteString(w, strings.ReplaceAll(page, "{{TRACKER_URL}}", trackerURL()))
	}

	registerPWA(mux, versionedHTML)
	mux.HandleFunc("GET /", dashboardHandler)
	mux.HandleFunc("GET /stats", dashboardHandler)
	mux.HandleFunc("GET /debug", dashboardHandler)
	mux.HandleFunc("GET /debug/test", dashboardHandler)
	mux.HandleFunc("GET /player-profile", playerProfileHandler)
	mux.HandleFunc("GET /twitch-live", twitchLiveHandler)
	mux.HandleFunc("GET /debug/twitch-preview", ownerDashboardOnly(twitchLivePreviewHandler))
	mux.HandleFunc("POST /debug/twitch-preview", ownerDashboardOnly(twitchLivePreviewHandler))

	badgeFiles := http.StripPrefix("/badges/", http.FileServer(http.Dir("./badge")))
	mux.Handle("GET /badges/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/") { http.NotFound(w, r); return }
		w.Header().Set("Cache-Control", "public, max-age=86400")
		if serveSmallBadge(w, r) { return }
		badgeFiles.ServeHTTP(w, r)
	}))

	// Theme artwork (katana, backgrounds, peak-card decorations).
	mux.Handle("GET /assets/", assetsHandler())

	// Secret-key check for the hidden themes (keys live in THEME_SECRET_CODE, THEME_SECRET_CODE_NARUTO and THEME_SECRET_CODE_PURPLE).
	mux.HandleFunc("POST /unlock-theme", themeUnlockHandler(limiter))
 mux.HandleFunc("GET /theme-resets",func(w http.ResponseWriter,r *http.Request){themeResetResponse(w,http.MethodGet,"")})
 mux.HandleFunc("POST /debug/theme-resets",ownerDashboardOnly(func(w http.ResponseWriter,r *http.Request){
  if !debugSameOrigin(r){writeJSON(w,403,map[string]string{"error":"Invalid origin"});return}
  r.Body=http.MaxBytesReader(w,r.Body,1024)
  var body struct{Theme string `json:"theme"`}
  if json.NewDecoder(r.Body).Decode(&body)!=nil||(body.Theme!="all"&&body.Theme!="kaoruko"&&body.Theme!="naruto"&&body.Theme!="purple"){writeJSON(w,400,map[string]string{"error":"Invalid theme"});return}
  themeResetResponse(w,http.MethodPost,body.Theme)
 }))

	// Opt-in debug endpoint. Only aggregate, non-secret process measurements.
	mux.HandleFunc("POST /debug/login",debugLogin)
	mux.HandleFunc("POST /debug/logout",debugLogout)
	mux.HandleFunc("GET /debug/session",func(w http.ResponseWriter,r *http.Request){
	 writeJSON(w,200,map[string]bool{"configured":debugConfigured(),"authenticated":debugAuthorized(r)})
	})
	// Owner-only, on-demand capability probe. Never returns replay links or player identities.
	var matchProbeMu sync.Mutex
	var matchProbeAt time.Time
	mux.HandleFunc("GET /debug/match-history", ownerDashboardOnly(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !matchProbeMu.TryLock() {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error":"Match history probe already running"})
			return
		}
		defer matchProbeMu.Unlock()
		if time.Since(matchProbeAt) < 30*time.Second {
			w.Header().Set("Retry-After", "30")
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error":"Wait 30 seconds between probes"})
			return
		}
		if !app.mu.TryLock() {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error":"Authentication or statistics request busy; retry"})
			return
		}
		if app.rpc == nil || !app.rpc.IsConnected() || !time.Now().Before(app.expiresAt) {
			app.mu.Unlock()
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error":"No active authenticated PsyNet connection"})
			return
		}
		rpc := app.rpc
		app.mu.Unlock()
		matchProbeAt = time.Now()
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		started := time.Now()
		matches, err := rpc.GetMatchHistory(ctx)
		elapsed := time.Since(started).Milliseconds()
		if err != nil {
			category := "rpc_error"
			if ctx.Err() != nil { category = "timeout_or_cancelled" } else if strings.Contains(strings.ToLower(err.Error()), "unmarshal") { category = "response_decode_error" } else if strings.Contains(strings.ToLower(err.Error()), "permission") || strings.Contains(strings.ToLower(err.Error()), "unauthorized") || strings.Contains(strings.ToLower(err.Error()), "forbidden") { category = "access_denied" }
			writeJSON(w, http.StatusBadGateway, map[string]interface{}{"status":"failed","category":category,"duration_ms":elapsed,"replay_download_tested":false})
			return
		}
		type sample struct {
			Playlist int `json:"playlist"`
			Goals int `json:"goals"`
			Assists int `json:"assists"`
			Shots int `json:"shots"`
			Saves int `json:"saves"`
			Demolitions int `json:"demolitions"`
			Score int `json:"score"`
			ReplayURLPresent bool `json:"replay_url_present"`
		}
		samples := make([]sample, 0, 5)
		replayCount, httpsCount, trackedCount := 0, 0, 0
		for _, entry := range matches {
			hasReplay := strings.TrimSpace(entry.ReplayUrl) != ""
			if hasReplay {
				replayCount++
				if u, e := url.Parse(entry.ReplayUrl); e == nil && u.Scheme == "https" && u.Host != "" { httpsCount++ }
			}
			for _, player := range entry.Match.Players {
				if rankPlayerID == "" || player.PlayerID != rankPlayerID { continue }
				trackedCount++
				if len(samples) < 5 { samples = append(samples, sample{entry.Match.Playlist,player.Goals,player.Assists,player.Shots,player.Saves,player.Demolishes,player.Score,hasReplay}) }
				break
			}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"status":"ok","duration_ms":elapsed,"match_count":len(matches),
			"replay_url_count":replayCount,"https_replay_url_count":httpsCount,
			"tracked_player_match_count":trackedCount,"tracked_player_samples":samples,
			"replay_download_tested":false,
			"note":"Typed statistics may default to zero when upstream fields are absent; URL presence does not prove download access.",
		})
	}))
 mux.HandleFunc("GET /debug/history-integrity",ownerDashboardOnly(func(w http.ResponseWriter,r *http.Request){
  base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
  secret:=os.Getenv("AUTH_BRIDGE_SECRET")
  if base==""||secret==""||rankPlayerID==""{writeJSON(w,503,map[string]string{"error":"History integrity bridge not configured"});return}
  ctx,cancel:=context.WithTimeout(r.Context(),8*time.Second);defer cancel()
  req,err:=http.NewRequestWithContext(ctx,http.MethodGet,base+"/internal/history-integrity?player_id="+url.QueryEscape(rankPlayerID),nil)
  if err!=nil{writeJSON(w,503,map[string]string{"error":"History integrity unavailable"});return}
  req.Header.Set("Authorization","Bearer "+secret)
  resp,err:=bridgeClient.Do(req)
  if err!=nil{writeJSON(w,503,map[string]string{"error":"History integrity unavailable"});return}
  defer resp.Body.Close()
  if resp.StatusCode!=200{writeJSON(w,503,map[string]string{"error":fmt.Sprintf("History integrity bridge HTTP %d",resp.StatusCode)});return}
  var data struct {
   Success bool `json:"success"`
   SampledAt int64 `json:"sampled_at"`
   Summary struct {Total int64 `json:"total"`;Oldest *int64 `json:"oldest"`;Newest *int64 `json:"newest"`;InvalidRows int64 `json:"invalid_rows"`;InvalidConfirmations int64 `json:"invalid_confirmations"`;UnknownSeasonRows int64 `json:"unknown_season_rows"`} `json:"summary"`
   SuspiciousCounters *int64 `json:"suspicious_counters"`
   ConfirmedResetIntervals *int64 `json:"confirmed_reset_intervals"`
   ProbableResetIntervals *int64 `json:"probable_reset_intervals"`
   SeasonCoverage *struct {
    CalendarSeason24 int64 `json:"calendar_season24"`
    CalendarSeason25 int64 `json:"calendar_season25"`
    TransitionUnknown int64 `json:"transition_unknown"`
    RemainingUnknown int64 `json:"remaining_unknown"`
   } `json:"season_coverage"`
   CounterDetails []struct {
    PlaylistID int `json:"playlist_id"`
    MatchesPlayed int64 `json:"matches_played"`
    Season *string `json:"season"`
    ObservedAt int64 `json:"observed_at"`
    MMR float64 `json:"mmr"`
    Previous int64 `json:"previous"`
    PriorSeason *string `json:"prior_season"`
    PriorAt int64 `json:"prior_at"`
    PriorMMR float64 `json:"prior_mmr"`
    Reason string `json:"reason"`
   } `json:"counter_details"`
   DuplicateTimestampRows int64 `json:"duplicate_timestamp_rows"`
   Playlists []struct{PlaylistID int `json:"playlist_id"`;Total int64 `json:"total"`;Newest *int64 `json:"newest"`} `json:"playlists"`
  }
  if json.NewDecoder(io.LimitReader(resp.Body,16384)).Decode(&data)!=nil||!data.Success{writeJSON(w,503,map[string]string{"error":"Invalid history integrity response"});return}
  writeJSON(w,200,data)
 }))
 mux.HandleFunc("GET /debug/collector-health",ownerDashboardOnly(func(w http.ResponseWriter,r *http.Request){
  base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
  secret:=os.Getenv("AUTH_BRIDGE_SECRET")
  if base==""||secret=="" {writeJSON(w,503,map[string]string{"error":"Collector health bridge not configured"});return}
  ctx,cancel:=context.WithTimeout(r.Context(),5*time.Second);defer cancel()
  req,err:=http.NewRequestWithContext(ctx,http.MethodGet,base+"/internal/collector-health",nil)
  if err!=nil {writeJSON(w,503,map[string]string{"error":"Collector health unavailable"});return}
  req.Header.Set("Authorization","Bearer "+secret)
  resp,err:=bridgeClient.Do(req)
  if err!=nil {writeJSON(w,503,map[string]string{"error":"Collector health unavailable"});return}
  defer resp.Body.Close()
  if resp.StatusCode!=200 {writeJSON(w,503,map[string]string{"error":fmt.Sprintf("Collector health bridge HTTP %d",resp.StatusCode)});return}
  var data struct {Success bool `json:"success"`;Collectors []struct{Failures []struct{At int64 `json:"at"`;Status string `json:"status"`} `json:"failures"`;Name string `json:"name"`;LastAttempt *int64 `json:"last_attempt"`;LastSuccess *int64 `json:"last_success"`;Status string `json:"status"`;ConsecutiveFailures int `json:"consecutive_failures"`} `json:"collectors"`;SampledAt int64 `json:"sampled_at"`}
  if json.NewDecoder(io.LimitReader(resp.Body,16384)).Decode(&data)!=nil||!data.Success{writeJSON(w,503,map[string]string{"error":"Invalid collector health response"});return}
  writeJSON(w,200,data)
 }))
	mux.HandleFunc("GET /debug/performance",func(w http.ResponseWriter,r *http.Request){
	 if !debugAuthorized(r){writeJSON(w,401,map[string]string{"error":"Debug login required"});return}
	 writeJSON(w,http.StatusOK,perfSnapshot(app))
	})
	healthGameBuild, _ := rlapi.NewPsyNet().GetVersion()
	if configured := os.Getenv("RL_GAME_VERSION"); configured != "" {
		healthGameBuild = configured
	}
	if !regexp.MustCompile(`^[0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10}package main

import (
	"context"
	"compress/gzip"
	"crypto/sha256"
	"crypto/rand"
	"encoding/base64"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"regexp"
	"runtime"
	"runtime/metrics"
	"sort"
	"io"
	"io/fs"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dank/rlapi"
)

//go:embed web/index.html web/style.css web/app.js web/rl-shield.webp web/rl-shield-padded.svg web/manifest.webmanifest web/sw.js web/pwa-offline.html web/pwa.js web/pwa-icons/*.png
var dashboardFiles embed.FS

var rankPlayerID = os.Getenv("RL_PLAYER_ID")

func trackerURL() string {
	return "https://rocketleague.tracker.network/rocket-league/profile/steam/" + steamProfileID + "/overview"
}

var shortRankNames = []string{
	"U",
	"B I", "B II", "B III",
	"S I", "S II", "S III",
	"G I", "G II", "G III",
	"P I", "P II", "P III",
	"D I", "D II", "D III",
	"C I", "C II", "C III",
	"GC I", "GC II", "GC III",
	"SSL",
}

var divisionNames = []string{"I", "II", "III", "IV"}

// Season lookup is isolated from the authenticated game connection. It runs
// only during the existing peak synchronization, never on the rank request path.
const officialSeasonURL = "https://www.rocketleague.com/"
const officialPatchURL = "https://www.rocketleague.com/news/tag/patch-notes"

var seasonLookup struct {
	mu sync.Mutex
	number int
	candidate int
	checkedAt time.Time
	confirmedAt time.Time
}
var seasonHTTP = &http.Client{Timeout: 8 * time.Second}
var seasonHeading = regexp.MustCompile(`(?is)<h[23]\b[^>]*>(.*?)</h[23]>`)
var seasonTag = regexp.MustCompile(`(?s)<[^>]*>`)
var seasonTitle = regexp.MustCompile(`(?i)^Season\s+([0-9]{1,3})$`)
var seasonArticleLink = regexp.MustCompile(`(?i)href\s*=\s*["']((?:https://www\.rocketleague\.com)?/news/[a-z0-9-]+/?)["']`)
var seasonLive = regexp.MustCompile(`(?i)Season\s+([0-9]{1,3})(?:\s+Rocket Pass)?\s+(?:is now live|has arrived|is live|live)\b`)
var seasonLaunch = regexp.MustCompile(`(?i)Season\s+([0-9]{1,3})\s+(?:launches|starts|begins|kicks off)\s+(?:on\s+)?([A-Za-z]+\s+[0-9]{1,2},\s+[0-9]{4})`)

func officialSeasonPage(endpoint string) (string, error) {
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil { return "", err }
	req.Header.Set("Accept", "text/html")
	resp, err := seasonHTTP.Do(req)
	if err != nil { return "", err }
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK { return "", fmt.Errorf("season source HTTP %d", resp.StatusCode) }
	if resp.Request.URL.Hostname() != "www.rocketleague.com" && resp.Request.URL.Hostname() != "rocketleague.com" {
		return "", fmt.Errorf("unexpected season source")
	}
	const maxPage = 8 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxPage+1))
	if err != nil { return "", err }
	if len(body) > maxPage { return "", fmt.Errorf("season source too large") }
	return string(body), nil
}

func seasonText(raw string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(html.UnescapeString(seasonTag.ReplaceAllString(raw, " ")), "\u200b", "")), " ")
}

func homepageSeason(raw string) int {
	found := 0
	for _, heading := range seasonHeading.FindAllStringSubmatch(raw, -1) {
		match := seasonTitle.FindStringSubmatch(seasonText(heading[1]))
		if match == nil { continue }
		n, err := strconv.Atoi(match[1])
		if err != nil || n < 1 { continue }
		if found != 0 && found != n { return 0 }
		found = n
	}
	return found
}

// A date-only announcement cannot establish the exact start hour. Conservatively
// wait until that calendar date has ended in Pacific time (UTC-8 upper bound).
func confirmedSeasonLaunch(raw string, number int, now time.Time) bool {
	plain := seasonText(raw)
	for _, match := range seasonLive.FindAllStringSubmatch(plain, -1) {
		n, _ := strconv.Atoi(match[1]); if n == number { return true }
	}
	for _, match := range seasonLaunch.FindAllStringSubmatch(plain, -1) {
		n, _ := strconv.Atoi(match[1])
		if n != number { continue }
		date, err := time.Parse("January 2, 2006", match[2])
		if err != nil { date, err = time.Parse("Jan 2, 2006", match[2]) }
		if err == nil && !now.Before(date.Add(32*time.Hour)) { return true }
	}
	return false
}

// The official news and patch indexes may lag behind the season article.
// A verified live article is a lower bound, not a guess about future seasons.
const officialNewsURL = "https://www.rocketleague.com/news"
const confirmedSeason25URL = "https://www.rocketleague.com/news/rocket-league-season-25-celebrates-the-legends"
var seasonNumberInLink = regexp.MustCompile(`(?i)(?:season-|s)([0-9]{1,3})(?:-|/|$)`)

func seasonNumberFromLink(link string) int {
 m:=seasonNumberInLink.FindStringSubmatch(link);if m==nil{return 0};n,_:=strconv.Atoi(m[1]);return n
}
func detectOfficialSeason(now time.Time) (int, error) {
 return detectSeasonFromPages(now,officialSeasonPage)
}

// Explicitly verified by the dated December 14 announcement. The fallback
// expires at the start of the published final day (Pacific time), rather than
// assuming an exact rollover hour that the announcement does not specify.
func detectSeasonFromPages(now time.Time, page func(string)(string,error)) (int,error) {
 knownStart:=time.Date(2026,12,14,17,0,0,0,time.UTC) // Official v2.80 patch notes: 9 AM PT
 knownEnd:=time.Date(2027,3,18,7,0,0,0,time.UTC)
 best,candidate:=0,0
 if !now.Before(knownStart)&&now.Before(knownEnd){
  best=25
  // Verify the direct official article even if the news index is stale.
  // The known dated announcement remains a fallback for transient failures.
  if article,err:=page(confirmedSeason25URL);err==nil&&!confirmedSeasonLaunch(article,25,now){
   log.Printf("Season 25 announcement wording changed; retaining verified launch observation")
  }
 }
 if home,err:=page(officialSeasonURL);err==nil{
  candidate=homepageSeason(home)
  if candidate==24&&now.Before(knownStart){best=24}
 }
 seen:=make(map[string]bool)
 checked:=0
 for _,indexURL:=range []string{officialNewsURL,officialPatchURL}{
  index,err:=page(indexURL);if err!=nil{continue}
  for _,match:=range seasonArticleLink.FindAllStringSubmatch(index,-1){
   link:=match[1];n:=seasonNumberFromLink(link)
   if n<=best||n<24{continue}
   // Do not re-confirm an expired season from its historical announcement.
   if n<=25&&!now.Before(knownEnd){continue}
   if strings.HasPrefix(link,"/"){link="https://www.rocketleague.com"+link}
   if seen[link]{continue};seen[link]=true
   if n>candidate{candidate=n}
   if checked>=5{continue};checked++
   article,err:=page(link)
   if err==nil&&confirmedSeasonLaunch(article,n,now)&&n>best{best=n}
  }
 }
 if candidate>best{return candidate,fmt.Errorf("official launch not yet confirmed for season %d",candidate)}
 if best==0{return 0,fmt.Errorf("active season unavailable")}
 return best,nil
}

func currentSeason(now time.Time) string {
 if override:=strings.TrimSpace(os.Getenv("RL_SEASON"));override!=""{
  if strings.HasPrefix(strings.ToLower(override),"season "){return override};return "Season "+override
 }
 // Known official windows are evaluated against the snapshot timestamp, not
 // the time a browser last requested /season. Otherwise cached snapshots older
 // than that request can incorrectly be tagged Season unknown.
 s24Start:=time.Date(2026,9,23,16,0,0,0,time.UTC)
 s25Start:=time.Date(2026,12,14,17,0,0,0,time.UTC)
 s25End:=time.Date(2027,3,18,7,0,0,0,time.UTC)
 if !now.Before(s25Start.Add(-time.Hour))&&now.Before(s25Start){return "Season unknown"}
 if !now.Before(s24Start)&&now.Before(s25Start){return "Season 24"}
 if !now.Before(s25Start)&&now.Before(s25End){return "Season 25"}
 seasonLookup.mu.Lock()
 defer seasonLookup.mu.Unlock()
 interval:=6*time.Hour
 if seasonLookup.confirmedAt.IsZero(){interval=15*time.Minute}
 if seasonLookup.checkedAt.IsZero()||time.Since(seasonLookup.checkedAt)>=interval{
  seasonLookup.checkedAt=time.Now()
  number,err:=detectOfficialSeason(now)
  if number>0{seasonLookup.candidate=number}
  if err==nil&&number>=seasonLookup.number{seasonLookup.number=number;seasonLookup.confirmedAt=now}else{log.Printf("Official season verification unavailable: %v",err);seasonLookup.confirmedAt=time.Time{}}
 }
 if seasonLookup.number>0&&!seasonLookup.confirmedAt.IsZero()&&!now.Before(seasonLookup.confirmedAt){return fmt.Sprintf("Season %d",seasonLookup.number)}
 return "Season unknown"
}

type App struct {
 deviceAuthResult string
	stats statsCache
	mu           sync.Mutex
	egs          *rlapi.EGS
	rpc          *rlapi.PsyNetRPC
	device       *rlapi.DeviceAuthResponse
	refreshToken string
	accessToken  string
	accountID    string
	expiresAt    time.Time
	authState    string
	authError    string
	persistPending bool
	persistRetry time.Time
	authRetry time.Time
	authFailures int
	manualRequired bool
	deviceDeadline time.Time
	bridgeStatus string
	epicStatus string
	psyStatus string
}

// A snapshot is immutable once published. Both public endpoints share it.
type statsSnapshot struct {
	skills []rlapi.Skill
	rewards rlapi.RewardLevels
	response map[string]json.RawMessage
	fetchedAt time.Time
}

type statsCache struct {
	mu sync.Mutex
	snapshot *statsSnapshot
	inFlight chan struct{}
	retryAt time.Time
	failures int
	lastErr error
	peaks []HistoricalPeak
	peakChecked *statsSnapshot
	peakBusy bool
	peakRetryAt time.Time
	peakStatus string
}

func statsTTL() time.Duration {
	raw := strings.TrimSpace(os.Getenv("STATS_CACHE_TTL"))
	if raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 1 && n <= 300 {
			return time.Duration(n)*time.Second
		}
		if d, err := time.ParseDuration(raw); err == nil && d >= time.Second && d <= 5*time.Minute {
			return d
		}
	}
	return 15*time.Second
}

// Bound upstream retries during outages, while retaining the last verified snapshot.
func statsRecoveryDelay(failures int) time.Duration {
 switch {
 case failures<=1:return 15*time.Second
 case failures==2:return 30*time.Second
 default:return 60*time.Second
 }
}

func (a *App) fetchStatsSnapshot() (*statsSnapshot, error) {
	if _, _, err := rlapi.ParsePlayerID(rankPlayerID); rankPlayerID == "" || err != nil {
		return nil, fmt.Errorf("player ID missing or invalid")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.ensureAuthLocked(); err != nil { return nil, err }
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	started:=time.Now()
	result, err := a.rpc.GetCompetitiveSnapshot(ctx, rlapi.PlayerID(rankPlayerID))
	if err==nil && (result==nil || !completeCompetitiveSkills(result.Skills)) {err=fmt.Errorf("incomplete competitive skills")}
 dependencyResult("PsyNet player skill",started,err)
	if err != nil { return nil, err }
	raw, err := json.Marshal(result)
	if err != nil { return nil, err }
	var response map[string]json.RawMessage
	if err := json.Unmarshal(raw, &response); err != nil { return nil, err }
	return &statsSnapshot{skills: result.Skills, rewards: result.RewardLevels, response: response, fetchedAt: time.Now().UTC()}, nil
}

func (a *App) sharedStats(ctx context.Context) (*statsSnapshot, bool, error) {
	c := &a.stats
	for {
		c.mu.Lock()
		now := time.Now()
		if c.snapshot != nil && now.Sub(c.snapshot.fetchedAt) < statsTTL() {
			snapshot := c.snapshot
			c.mu.Unlock()
			return snapshot, false, nil
		}
		if now.Before(c.retryAt) {
			snapshot, err := c.snapshot, c.lastErr
			c.mu.Unlock()
			if snapshot != nil { return snapshot, true, nil }
			return nil, false, err
		}
		wait := c.inFlight
		if wait == nil {
			wait = make(chan struct{})
			c.inFlight = wait
			go func(done chan struct{}) {
				snapshot, err := a.fetchStatsSnapshot()
				c.mu.Lock()
				if err == nil {
					c.snapshot = snapshot
					c.retryAt = time.Time{}
					c.failures = 0
				} else {
					log.Print("Statistics refresh failed")
					if c.failures<3 {c.failures++}
					c.retryAt = time.Now().Add(statsRecoveryDelay(c.failures))
				}
				c.lastErr = err
				c.inFlight = nil
				close(done)
				c.mu.Unlock()
			}(wait)
		}
		c.mu.Unlock()
		select {
		case <-ctx.Done(): return nil, false, ctx.Err()
		case <-wait:
		}
	}
}

// Publish existing D1 records before doing season discovery or saving new peaks.
// A failed read/write remains retryable even for the same cached snapshot.
func (a *App) cachedPeaks(snapshot *statsSnapshot) ([]HistoricalPeak, string) {
	c := &a.stats
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.peakChecked != snapshot && !c.peakBusy && c.snapshot == snapshot && !time.Now().Before(c.peakRetryAt) {
		c.peakBusy = true
		c.peakStatus = "syncing"
		go func() {
			peaks, err := loadHistoricalPeaks(rankPlayerID)
			if err == nil {
				c.mu.Lock()
				c.peaks = peaks
				c.mu.Unlock()
			} else {
				log.Printf("Could not load historical peaks: %v", err)
			}
			// Season lookup must never delay publication of already saved records.
			saved, saveErr := saveHistoricalPeaks(rankPlayerID, snapshot.skills, snapshot.fetchedAt)
			if saveErr != nil {
				log.Printf("Could not save historical peaks: %v", saveErr)
			}
			if saved {
				updated, readErr := loadHistoricalPeaks(rankPlayerID)
				if readErr == nil {
					peaks, err = updated, nil
				} else {
					err = readErr
					log.Printf("Could not reload historical peaks: %v", readErr)
				}
			}
			c.mu.Lock()
			defer c.mu.Unlock()
			if err == nil { c.peaks = peaks }
			if err == nil && saveErr == nil {
				c.peakChecked = snapshot
				c.peakRetryAt = time.Time{}
				c.peakStatus = "ready"
			} else {
				c.peakRetryAt = time.Now().Add(15*time.Second)
				c.peakStatus = "unavailable"
			}
			c.peakBusy = false
		}()
	}
	if c.peaks == nil {
		status := c.peakStatus
		if status == "" { status = "syncing" }
		return []HistoricalPeak{}, status
	}
	return c.peaks, c.peakStatus
}

type HistoricalPeak struct {
	PlayerID        string  `json:"player_id"`
	PlaylistID      int     `json:"playlist_id"`
	PeakMMR         float64 `json:"peak_mmr"`
	Tier            int     `json:"tier"`
	Division        int     `json:"division"`
	Season          string  `json:"season"`
	FirstRecordedAt string  `json:"first_recorded_at"`
}

var bridgeClient = &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func bridge(method, token string) (output []byte, resultErr error) {
 start:=time.Now();defer func(){dependencyResult("Cloudflare auth bridge",start,resultErr)}()
	endpoint := os.Getenv("AUTH_BRIDGE_URL")
	secret := os.Getenv("AUTH_BRIDGE_SECRET")

	if endpoint == "" || secret == "" {
		return nil, fmt.Errorf("authentication bridge is not configured")
	}

	var body io.Reader
	if method == http.MethodPost {
		data, err := json.Marshal(map[string]string{"refresh_token": token})
		if err != nil {
			return nil, err
		}
		body = strings.NewReader(string(data))
	}

	req, err := http.NewRequest(method, endpoint, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := bridgeClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, 131073))
	if err != nil || len(data)>131072 { return nil, fmt.Errorf("invalid authentication response") }
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("bridge returned HTTP %d", resp.StatusCode)
	}
	return data, nil
}

func saveToken(token string) error {
	if strings.TrimSpace(token)=="" { return fmt.Errorf("empty credential") }
 data, err := bridge(http.MethodPost, token)
 if err != nil { return err }
 var ack struct{Success bool}
 if json.Unmarshal(data,&ack)!=nil || !ack.Success { return fmt.Errorf("credential persistence unconfirmed") }
 return nil
}

// peakBridge calls the authenticated /internal/peaks endpoint on the same
// Cloudflare Worker used by the authentication bridge.
func peakBridge(method, playerID string, payload interface{}) (output []byte, resultErr error) {
 start:=time.Now();defer func(){dependencyResult("Cloudflare peak bridge",start,resultErr)}()
	baseURL := strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"), "/")
	secret := os.Getenv("AUTH_BRIDGE_SECRET")
	if baseURL == "" || secret == "" {
		return nil, fmt.Errorf("peak bridge is not configured")
	}

	baseURL = strings.TrimSuffix(baseURL, "/internal/auth")
	endpoint := baseURL + "/internal/peaks"

	var body io.Reader
	if method == http.MethodGet {
		endpoint += "?player_id=" + url.QueryEscape(playerID)
	}
	if method == http.MethodPost {
		data, err := json.Marshal(payload)
		if err != nil {
			return nil, err
		}
		body = strings.NewReader(string(data))
	}

	req, err := http.NewRequest(method, endpoint, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := bridgeClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("peak bridge returned HTTP %d: %s", resp.StatusCode, string(data))
	}
	return data, nil
}

// Send all three main playlists in one Worker request, then retrieve their
// stored peaks. D1 only replaces a record when the new MMR is higher.
func saveHistoricalPeaks(playerID string, skills []rlapi.Skill, observedAt time.Time) (bool, error) {
	season := currentSeason(observedAt)
	records := make([]map[string]interface{}, 0, 3)

	for _, skill := range skills {
		if skill.Playlist != 10 && skill.Playlist != 11 && skill.Playlist != 13 {
			continue
		}
		if skill.Tier <= 0 {
			continue
		}

		mmr := skill.MMR*20 + 100
		if math.IsNaN(mmr) || math.IsInf(mmr, 0) || mmr < 0 || mmr > 5000 {
			continue
		}

		records = append(records, map[string]interface{}{
			"playlist_id": skill.Playlist,
			"mmr":         mmr,
			"tier":        skill.Tier,
			"division":    skill.Division,
			"season":      season,
		})
	}

	if len(records) == 0 { return false, nil }
	payload := map[string]interface{}{
		"player_id": playerID,
		"records": records,
	}
	_, err := peakBridge(http.MethodPost, playerID, payload)
	return err == nil, err
}

func loadHistoricalPeaks(playerID string) ([]HistoricalPeak, error) {
	data, err := peakBridge(http.MethodGet, playerID, nil)
	if err != nil { return nil, err }
	var response struct {
		Success bool             `json:"success"`
		Peaks []HistoricalPeak   `json:"peaks"`
	}
	if err := json.Unmarshal(data, &response); err != nil { return nil, err }
	if !response.Success { return nil, fmt.Errorf("peak bridge did not confirm success") }
	if response.Peaks == nil { response.Peaks = []HistoricalPeak{} }
	return response.Peaks, nil
}

func (a *App) connectLocked() error {
	if a.rpc != nil {
		a.rpc.Close()
		a.rpc = nil
	}

	psynet := rlapi.NewPsyNet()
	version := os.Getenv("RL_GAME_VERSION")
	feature := os.Getenv("RL_FEATURE_SET")
	secret := os.Getenv("RL_BUILD_SECRET")

	if version != "" || feature != "" || secret != "" {
		if version == "" || feature == "" || secret == "" {
			return fmt.Errorf("RL_GAME_VERSION, RL_FEATURE_SET and RL_BUILD_SECRET must all be configured together")
		}
		psynet.SetVersion(version, feature)
		psynet.SetBuildSecret(secret)
	}

	started:=time.Now()
	rpc, err := psynet.AuthPlayer(a.accessToken, a.accountID, "")
	dependencyResult("PsyNet login",started,err)
	if err != nil {
		return err
	}
	a.rpc = rpc
	return nil
}

// All token rotation, persistence and PsyNet connection changes are serialized
// by App.mu. Never replace a fresh in-memory token with an older D1 token.
func (a *App) installTokenLocked(token *rlapi.EOSTokenResponse) error {
	if token == nil || token.RefreshToken == "" || token.AccessToken == "" || token.AccountID == "" {
		return fmt.Errorf("Epic returned incomplete credentials")
	}
	if a.rpc != nil {
		a.rpc.Close()
		a.rpc = nil
	}
	a.refreshToken = token.RefreshToken
	a.accessToken = token.AccessToken
	a.accountID = token.AccountID
	a.expiresAt = time.Now().Add(time.Duration(token.ExpiresIn) * time.Second)
	if parsed, err := time.Parse(time.RFC3339, token.ExpiresAt); err == nil {
		a.expiresAt = parsed
	}
	a.epicStatus = "authenticated"
	a.manualRequired = false
	a.persistPending = true
	a.persistRetry = time.Time{}
	// Store in RAM before attempting the bridge. The current process remains
	// usable during D1 outages, although a restart before persistence is risky.
	a.persistLocked()
	return nil
}

func (a *App) persistLocked() {
	if !a.persistPending || time.Now().Before(a.persistRetry) {
		return
	}
	if err := saveToken(a.refreshToken); err != nil {
		a.bridgeStatus = "save_pending"
		a.persistRetry = time.Now().Add(15*time.Second)
		log.Println("Authentication bridge save failed; retaining latest token in memory")
		return
	}
	a.persistPending = false
	a.persistRetry = time.Time{}
	a.bridgeStatus = "saved"
}

func (a *App) authFailureLocked(stage string, err error) error {
	a.authFailures++
	delay := []time.Duration{5*time.Second, 15*time.Second, 30*time.Second, 60*time.Second}
	idx := a.authFailures-1
	if idx >= len(delay) { idx = len(delay)-1 }
	a.authRetry = time.Now().Add(delay[idx])
	a.authState = "recovering"
	a.authError = stage + " temporarily unavailable"
	if stage == "PsyNet" {
        cause := rlapi.PsyNetFailureCode(err)
        a.authError = "PsyNet temporarily unavailable: " + cause
        log.Printf("Authentication recovery: PsyNet failed; cause=%s; retry in %s", cause, delay[idx])
    } else {
        log.Printf("Authentication recovery: %s failed; retry in %s", stage, delay[idx])
    }
	return fmt.Errorf("%s: %w", stage, err)
}

func invalidRefresh(err error) bool {
	if err == nil { return false }
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "invalid_grant") ||
		strings.Contains(msg, "invalid_refresh_token") ||
		strings.Contains(msg, "refresh_token_not_found") ||
		strings.Contains(msg, "refresh_token_expired")
}

func (a *App) ensureAuthLocked() error {
	// Manual device authorization owns the token lifecycle until it finishes.
	if a.authState == "awaiting_authorization" && time.Now().After(a.deviceDeadline) {
		a.device = nil
		a.authState = "recovering"
	}
	if a.authState == "starting" || a.authState == "processing" || a.authState == "awaiting_authorization" {
		if a.rpc != nil && a.rpc.IsConnected() && time.Now().Before(a.expiresAt) { return nil }
		return fmt.Errorf("manual authorization in progress")
	}
	a.persistLocked()
	if a.manualRequired {
		return fmt.Errorf("manual Epic authorization required")
	}
	usable := a.rpc != nil && a.rpc.IsConnected() && time.Now().Before(a.expiresAt)
	if time.Now().Before(a.authRetry) {
		if usable { return nil }
		return fmt.Errorf("authentication recovery is waiting to retry")
	}
	if a.refreshToken == "" {
		data, err := bridge(http.MethodGet, "")
		if err != nil {
			a.bridgeStatus = "unavailable"
			return a.authFailureLocked("bridge read", err)
		}
		var saved struct { RefreshToken string `json:"refresh_token"` }
		if err := json.Unmarshal(data, &saved); err != nil {
			a.bridgeStatus = "invalid_response"
			return a.authFailureLocked("bridge read", err)
		}
		if saved.RefreshToken == "" {
			a.bridgeStatus = "no_token"
			a.manualRequired = true
			a.authState = "manual_required"
			a.authError = "No saved Epic credentials"
			return fmt.Errorf("manual Epic authorization required")
		}
		a.bridgeStatus = "loaded"
		a.refreshToken = saved.RefreshToken
	}
	if a.accessToken == "" || time.Until(a.expiresAt) < 5*time.Minute {
		started:=time.Now()
		token, err := a.egs.RefreshEOSToken(a.refreshToken)
		dependencyResult("Epic token refresh",started,err)
		if err != nil {
			a.epicStatus = "refresh_failed"
			if invalidRefresh(err) {
				a.manualRequired = true
				a.authState = "manual_required"
				a.authError = "Epic rejected the refresh token"
				return fmt.Errorf("manual Epic authorization required")
			}
			failure := a.authFailureLocked("Epic refresh", err)
			if usable { return nil }
			return failure
		}
		if err := a.installTokenLocked(token); err != nil {
			return a.authFailureLocked("Epic token", err)
		}
	}
	if a.rpc == nil || !a.rpc.IsConnected() {
		if err := a.connectLocked(); err != nil {
			a.psyStatus = "disconnected"
			return a.authFailureLocked("PsyNet", err)
		}
	}
	a.psyStatus = "connected"
	a.authState = "authenticated"
	a.authError = ""
	a.authFailures = 0
	a.authRetry = time.Time{}
	return nil
}

// The HTTP listener can start immediately; this worker restores and maintains
// authentication even without a visitor. It stops with the Render process.
func (a *App) maintainAuth() {
	ticker := time.NewTicker(5*time.Second)
	defer ticker.Stop()
	for {
		a.mu.Lock()
		_ = a.ensureAuthLocked()
		a.mu.Unlock()
		<-ticker.C
	}
}

func adminOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		expected := os.Getenv("WEBADMIN_PASSWORD")
		_, password, ok := r.BasicAuth()
		w.Header().Set("Cache-Control", "private, no-store")
        if site:=r.Header.Get("Sec-Fetch-Site");site=="cross-site" || site=="same-site" {
            http.Error(w, "Same-origin administration required", http.StatusForbidden)
            return
        }
        got,want:=sha256.Sum256([]byte(password)),sha256.Sum256([]byte(expected))
        if expected == "" || !ok || subtle.ConstantTimeCompare(got[:],want[:])!=1 {
			w.Header().Set("WWW-Authenticate", `Basic realm="Rocket League API"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		next(w, r)
	}
}

func writeJSON(w http.ResponseWriter, status int, value interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeText(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = fmt.Fprint(w, message)
}

func formatRank(skill rlapi.Skill) string {
	mmr := int(math.Round(skill.MMR*20 + 100))
	if skill.Tier < 0 || skill.Tier >= len(shortRankNames) {
		return fmt.Sprintf("Unknown | %d MMR | WS: %+d", mmr, skill.WinStreak)
	}
	rank := shortRankNames[skill.Tier]
	if skill.Tier == 0 || skill.Tier == 22 {
		return fmt.Sprintf("%s | %d MMR | WS: %+d", rank, mmr, skill.WinStreak)
	}
	if skill.Division < 0 || skill.Division >= len(divisionNames) {
		return fmt.Sprintf("%s | %d MMR | WS: %+d", rank, mmr, skill.WinStreak)
	}
	return fmt.Sprintf("%s Div %s | %d MMR | WS: %+d", rank, divisionNames[skill.Division], mmr, skill.WinStreak)
}

// ---------------------------------------------------------------------------
// Theme secret-key validation
// ---------------------------------------------------------------------------

const (
	unlockWindow    = 10 * time.Minute // how long a failed attempt counts
	unlockMaxPerIP  = 5                // failed attempts allowed per client in the window
	unlockMaxGlobal = 40               // failed attempts allowed overall (backstop if IP headers are spoofed)
)

type unlockLimiter struct {
	mu     sync.Mutex
	perIP  map[string][]time.Time
	global []time.Time
}

func newUnlockLimiter() *unlockLimiter {
	return &unlockLimiter{perIP: make(map[string][]time.Time)}
}

func pruneAttempts(list []time.Time, now time.Time) []time.Time {
	cut := 0
	for cut < len(list) && now.Sub(list[cut]) >= unlockWindow {
		cut++
	}
	return list[cut:]
}

// wait returns how long the client must wait before trying again (0 = allowed).
func (l *unlockLimiter) wait(ip string, now time.Time) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()

	l.global = pruneAttempts(l.global, now)
	attempts := pruneAttempts(l.perIP[ip], now)
	if len(attempts) == 0 {
		delete(l.perIP, ip)
	} else {
		l.perIP[ip] = attempts
	}

	var wait time.Duration
	if len(attempts) >= unlockMaxPerIP {
		wait = unlockWindow - now.Sub(attempts[0])
	}
	if len(l.global) >= unlockMaxGlobal {
		if w := unlockWindow - now.Sub(l.global[0]); w > wait {
			wait = w
		}
	}
	return wait
}

func (l *unlockLimiter) fail(ip string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.perIP) > 10000 { // memory guard
		l.perIP = make(map[string][]time.Time)
	}
	l.perIP[ip] = append(l.perIP[ip], now)
	l.global = append(l.global, now)
}

func (l *unlockLimiter) reset(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.perIP, ip)
}

// clientIP prefers the proxy headers set by Cloudflare / the hosting platform.
// Those headers can be spoofed when the app is reached directly, which is why
// the limiter also has a global cap.
func clientIP(r *http.Request) string {
	if v := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); v != "" {
		return v
	}
	if v := r.Header.Get("X-Forwarded-For"); v != "" {
		return strings.TrimSpace(strings.Split(v, ",")[0])
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// Each secret key unlocks one hidden theme.
var themeKeys = []struct{ Theme, Env string }{
	{"kaoruko", "THEME_SECRET_CODE"},
	{"naruto", "THEME_SECRET_CODE_NARUTO"},
	{"purple", "THEME_SECRET_CODE_PURPLE"},
}

// themeResetBridge stores revocation generations outside the Render process.
func themeResetBridge(method, theme string) ([]byte,error) {
 base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
 secret:=os.Getenv("AUTH_BRIDGE_SECRET")
 if base==""||secret=="" {return nil,fmt.Errorf("theme reset bridge not configured")}
 var body io.Reader
 if method==http.MethodPost {data,_:=json.Marshal(map[string]string{"theme":theme});body=strings.NewReader(string(data))}
 req,err:=http.NewRequest(method,base+"/internal/theme-resets",body);if err!=nil{return nil,err}
 req.Header.Set("Authorization","Bearer "+secret);req.Header.Set("Content-Type","application/json")
 resp,err:=bridgeClient.Do(req);if err!=nil{return nil,err};defer resp.Body.Close()
 if resp.StatusCode!=200{return nil,fmt.Errorf("theme reset bridge HTTP %d",resp.StatusCode)}
 return io.ReadAll(io.LimitReader(resp.Body,4096))
}
func themeResetResponse(w http.ResponseWriter,method,theme string){
 w.Header().Set("Cache-Control","no-store")
 data,err:=themeResetBridge(method,theme)
 if err!=nil{log.Printf("Theme reset bridge failed: %v",err);message:="Theme reset storage unavailable";if method==http.MethodPost&&strings.HasPrefix(err.Error(),"theme reset bridge HTTP "){message=err.Error()};writeJSON(w,503,map[string]string{"error":message});return}
 w.Header().Set("Content-Type","application/json");_,_=w.Write(data)
}

// themeUnlockHandler checks the submitted key against the keys in the
// environment (THEME_SECRET_CODE, THEME_SECRET_CODE_NARUTO and THEME_SECRET_CODE_PURPLE).
// The secret never appears in the page or in any response.
func themeUnlockHandler(limiter *unlockLimiter) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		configured := 0
		for _, k := range themeKeys {
			if strings.TrimSpace(os.Getenv(k.Env)) != "" {
				configured++
			}
		}
		if configured == 0 {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Theme unlock is not configured"})
			return
		}

		ip := clientIP(r)
		if wait := limiter.wait(ip, time.Now()); wait > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Too many attempts"})
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		var body struct {
			Code string `json:"code"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid request"})
			return
		}

		// Hash both values so the comparison is constant-time and length-independent.
		given := sha256.Sum256([]byte(strings.TrimSpace(body.Code)))
		matched := ""
		for _, k := range themeKeys { // always checks every key, no early exit
			secret := strings.TrimSpace(os.Getenv(k.Env))
			if secret == "" {
				continue
			}
			wanted := sha256.Sum256([]byte(secret))
			if subtle.ConstantTimeCompare(given[:], wanted[:]) == 1 && matched == "" {
				matched = k.Theme
			}
		}
		if matched == "" {
			limiter.fail(ip, time.Now())
			time.Sleep(300 * time.Millisecond) // slows down guessing
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Incorrect secret key"})
			return
		}

		limiter.reset(ip)
		data,err:=themeResetBridge(http.MethodGet,"")
        if err!=nil{writeJSON(w,503,map[string]string{"error":"Theme reset storage unavailable"});return}
        var state struct{Epochs map[string]int `json:"epochs"`}
        if json.Unmarshal(data,&state)!=nil||state.Epochs==nil{writeJSON(w,503,map[string]string{"error":"Theme reset storage unavailable"});return}
        writeJSON(w,http.StatusOK,map[string]interface{}{"ok":true,"theme":matched,"epoch":state.Epochs[matched]})
	}
}

// ---------------------------------------------------------------------------
// Steam profile (display name + avatar for the dashboard header)
// ---------------------------------------------------------------------------

const (
	steamProfileID       = "76561198841328944"
	defaultProfileName   = "SQQP JR."
	defaultProfileAvatar = "https://avatars.fastly.steamstatic.com/0ff7d5dfc5c1241a2ba30e49a36cfcc87426a366_full.jpg"
)

type profileInfo struct {
	Name   string `json:"name"`
	Avatar string `json:"avatar"`
}

var (
	profileMu      sync.Mutex
	profileCache   = profileInfo{Name: defaultProfileName, Avatar: defaultProfileAvatar}
	profileFetched time.Time
	steamClient    = &http.Client{Timeout: 8 * time.Second}
)

func fetchSteamProfile() (profileInfo, error) {
	resp, err := steamClient.Get("https://steamcommunity.com/profiles/" + steamProfileID + "/?xml=1")
	if err != nil {
		return profileInfo{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return profileInfo{}, fmt.Errorf("steam returned HTTP %d", resp.StatusCode)
	}

	var doc struct {
		Name   string `xml:"steamID"`
		Avatar string `xml:"avatarFull"`
	}
	if err := xml.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&doc); err != nil {
		return profileInfo{}, err
	}

	name := strings.TrimSpace(doc.Name)
	avatar := strings.TrimSpace(doc.Avatar)
	if name == "" {
		return profileInfo{}, fmt.Errorf("steam profile has no name (is it public?)")
	}
	if u, err := url.Parse(avatar); err != nil || u.Scheme != "https" || !strings.HasSuffix(u.Hostname(), ".steamstatic.com") {
		avatar = defaultProfileAvatar
	}
	return profileInfo{Name: name, Avatar: avatar}, nil
}

// playerProfileHandler always answers 200 with usable data: live Steam values
// when available (cached 30 min), otherwise the last good / default values.
func playerProfileHandler(w http.ResponseWriter, r *http.Request) {
	profileMu.Lock()
	defer profileMu.Unlock()

	if time.Since(profileFetched) > 30*time.Minute {
		if info, err := fetchSteamProfile(); err == nil {
			profileCache = info
			profileFetched = time.Now()
		} else {
			log.Printf("Could not refresh Steam profile: %v", err)
			profileFetched = time.Now().Add(-25 * time.Minute) // retry in ~5 minutes
		}
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(profileCache)
}

// assetsHandler serves ./assets without directory listings.
func assetsHandler() http.Handler {
	files := http.StripPrefix("/assets/", http.FileServer(http.Dir("./assets")))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=3600")
		files.ServeHTTP(w, r)
	})
}

// Twitch status is independent of game auth. Unknown is not offline.
var twitchLiveCache struct {
 mu sync.Mutex
 expires, confirmed, tokenExpires time.Time
 live bool
 token string
}
var twitchStatusClient = &http.Client{Timeout: 5*time.Second}
var twitchUptimePattern = regexp.MustCompile(`(?i)^[0-9]+ (?:days?|hours?|minutes?|seconds?)(?:,? [0-9]+ (?:days?|hours?|minutes?|seconds?))*$`)

func twitchHelixStatus(ctx context.Context, id, secret string) (bool, error) {
 if twitchLiveCache.token == "" || time.Now().After(twitchLiveCache.tokenExpires) {
  form := url.Values{"client_id":{id},"client_secret":{secret},"grant_type":{"client_credentials"}}
  req, err := http.NewRequestWithContext(ctx,http.MethodPost,"https://id.twitch.tv/oauth2/token",strings.NewReader(form.Encode()))
  if err != nil { return false, err }
  req.Header.Set("Content-Type","application/x-www-form-urlencoded")
  resp, err := twitchStatusClient.Do(req)
  if err != nil { return false, err }
  defer resp.Body.Close()
  var token struct { AccessToken string `json:"access_token"`; ExpiresIn int `json:"expires_in"` }
  if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body,16384)).Decode(&token)!=nil || token.AccessToken=="" || token.ExpiresIn<=0 { return false,fmt.Errorf("Twitch token unavailable") }
  twitchLiveCache.token=token.AccessToken
  twitchLiveCache.tokenExpires=time.Now().Add(time.Duration(token.ExpiresIn)*time.Second-time.Minute)
 }
 req,err:=http.NewRequestWithContext(ctx,http.MethodGet,"https://api.twitch.tv/helix/streams?user_login=il3mrr",nil)
 if err!=nil{return false,err}
 req.Header.Set("Client-Id",id)
 req.Header.Set("Authorization","Bearer "+twitchLiveCache.token)
 resp,err:=twitchStatusClient.Do(req)
 if err!=nil{return false,err}
 defer resp.Body.Close()
 if resp.StatusCode==401{twitchLiveCache.token=""}
 var result struct { Data []struct { Type string `json:"type"` } `json:"data"` }
 if resp.StatusCode!=200||json.NewDecoder(io.LimitReader(resp.Body,65536)).Decode(&result)!=nil||result.Data==nil{return false,fmt.Errorf("Twitch status unavailable")}
 return len(result.Data)>0&&result.Data[0].Type=="live",nil
}
func twitchFallbackStatus(ctx context.Context)(bool,error){
 req,err:=http.NewRequestWithContext(ctx,http.MethodGet,"https://decapi.me/twitch/uptime/il3mrr",nil)
 if err!=nil{return false,err}
 resp,err:=twitchStatusClient.Do(req)
 if err!=nil{return false,err}
 defer resp.Body.Close()
 body,err:=io.ReadAll(io.LimitReader(resp.Body,1024))
 if resp.StatusCode!=200||err!=nil{return false,fmt.Errorf("Twitch fallback unavailable")}
 value:=strings.TrimSpace(string(body))
 if twitchUptimePattern.MatchString(value){return true,nil}
 if strings.EqualFold(value,"il3mrr is offline")||strings.EqualFold(value,"il3mrr is offline."){return false,nil}
 return false,fmt.Errorf("Unrecognized Twitch status")
}
func twitchLiveHandler(w http.ResponseWriter,r *http.Request){
 twitchLiveCache.mu.Lock()
 if time.Now().After(twitchLiveCache.expires){
  ctx,cancel:=context.WithTimeout(r.Context(),6*time.Second)
  id,secret:=os.Getenv("TWITCH_CLIENT_ID"),os.Getenv("TWITCH_CLIENT_SECRET")
  var live bool
  var err error
  if id!=""&&secret!=""{live,err=twitchHelixStatus(ctx,id,secret)}else{live,err=twitchFallbackStatus(ctx)}
  cancel()
  if err==nil{
   twitchLiveCache.live=live
   twitchLiveCache.confirmed=time.Now()
   twitchLiveCache.expires=time.Now().Add(30*time.Second)
  }else{
   twitchLiveCache.expires=time.Now().Add(10*time.Second)
   log.Print("Twitch status lookup unavailable; retaining last confirmed state")
  }
 }
 known:=!twitchLiveCache.confirmed.IsZero()&&time.Since(twitchLiveCache.confirmed)<5*time.Minute
 live:=known&&twitchLiveCache.live
 twitchLiveCache.mu.Unlock()
 w.Header().Set("Cache-Control","no-store")
 writeJSON(w,http.StatusOK,map[string]bool{"live":live,"known":known,"preview":twitchLivePreviewActive(time.Now())})
}

// History pages contain repeated field names and compress efficiently. Keep
// small responses uncompressed and limit concurrent compression CPU usage.
var historyCompressionSlots = make(chan struct{}, 2)
func acceptsHistoryGzip(value string) bool {
 for _,part:=range strings.Split(value,","){
  fields:=strings.Split(part,";")
  if !strings.EqualFold(strings.TrimSpace(fields[0]),"gzip"){continue}
  quality:=1.0
  for _,field:=range fields[1:]{
   k,v,ok:=strings.Cut(strings.TrimSpace(field),"=")
   if ok&&strings.EqualFold(strings.TrimSpace(k),"q"){
    n,err:=strconv.ParseFloat(strings.TrimSpace(v),64)
    if err!=nil||n<0||n>1{return false};quality=n
   }
  }
  return quality>0
 }
 return false
}
func writeHistoryResponse(w http.ResponseWriter,r *http.Request,data []byte){
 w.Header().Set("Content-Type","application/json")
 w.Header().Set("Cache-Control","no-store")
 w.Header().Add("Vary","Accept-Encoding")
 if len(data)>=4096&&acceptsHistoryGzip(r.Header.Get("Accept-Encoding")){
  select{
  case historyCompressionSlots<-struct{}{}:
   defer func(){<-historyCompressionSlots}()
   gz,err:=gzip.NewWriterLevel(w,gzip.BestSpeed)
   if err==nil{
    w.Header().Set("Content-Encoding","gzip")
    _,_=gz.Write(data);_=gz.Close();return
   }
  default:
  }
 }
 _,_=w.Write(data)
}

func historyBridge(method string, payload interface{}) (output []byte, resultErr error) {
 start:=time.Now();defer func(){dependencyResult("Cloudflare history bridge",start,resultErr)}()
 base := strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"), "/"), "/internal/auth")
 secret := os.Getenv("AUTH_BRIDGE_SECRET")
 if base == "" || secret == "" { return nil, fmt.Errorf("history bridge not configured") }
 endpoint := base + "/internal/history"
 var body io.Reader
 if method == http.MethodGet { endpoint += "?player_id=" + url.QueryEscape(rankPlayerID); if cursor,ok:=payload.(string);ok {endpoint+="&cursor="+url.QueryEscape(cursor)}; if query,ok:=payload.(url.Values);ok {endpoint+="&"+query.Encode()} } else {
  data, err := json.Marshal(payload); if err != nil { return nil, err }; body = strings.NewReader(string(data))
 }
 req, err := http.NewRequest(method, endpoint, body); if err != nil { return nil, err }
 req.Header.Set("Authorization", "Bearer "+secret)
 req.Header.Set("Content-Type", "application/json")
 resp, err := bridgeClient.Do(req); if err != nil { return nil, err }; defer resp.Body.Close()
 if resp.StatusCode != http.StatusOK { return nil, fmt.Errorf("history bridge HTTP %d", resp.StatusCode) }
 data, err := io.ReadAll(io.LimitReader(resp.Body, (4<<20)+1))
 if err!=nil || len(data)>4<<20 || !json.Valid(data) {return nil,fmt.Errorf("invalid history bridge response")}
 return data,nil
}


// Beta telemetry: bounded route aggregates, no request URLs, credentials,
// account identifiers, client IPs or bodies. All counters reset on restart.
var perfStarted = time.Now()
type dependencySample struct {Count uint64 `json:"count"`; Failures uint64 `json:"failures"`; LastMS float64 `json:"last_ms"`; LastOK bool `json:"last_ok"`; At time.Time `json:"at"`}
var dependencyState=struct{sync.Mutex; values map[string]dependencySample}{values:make(map[string]dependencySample)}
func dependencyResult(name string,start time.Time,err error){
 dependencyState.Lock();defer dependencyState.Unlock()
 v:=dependencyState.values[name];v.Count++;if err!=nil{v.Failures++};v.LastMS=float64(time.Since(start))/float64(time.Millisecond);v.LastOK=err==nil;v.At=time.Now().UTC();dependencyState.values[name]=v
}
func dependencySnapshot() map[string]dependencySample{
 dependencyState.Lock();defer dependencyState.Unlock()
 result:=make(map[string]dependencySample,len(dependencyState.values));for k,v:=range dependencyState.values{result[k]=v};return result
}
var debugSessions = struct {
 sync.Mutex
 tokens map[[32]byte]time.Time
 failures int
 retryAt time.Time
}{tokens:make(map[[32]byte]time.Time)}
func debugConfigured() bool {return os.Getenv("DEBUG_USERNAME")!="" && os.Getenv("DEBUG_PASSWORD")!=""}
func debugAuthorized(r *http.Request) bool {
 if !debugConfigured(){return false}
 c,err:=r.Cookie("__Host-rl_debug");if err!=nil{return false}
 hash:=sha256.Sum256([]byte(c.Value))
 debugSessions.Lock();defer debugSessions.Unlock()
 expiry,ok:=debugSessions.tokens[hash]
 return ok && time.Now().Before(expiry)
}
func ownerDashboardOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !debugAuthorized(r) {
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Owner sign-in required"})
			return
		}
		next(w, r)
	}
}

func debugSameOrigin(r *http.Request) bool {
 u,err:=url.Parse(r.Header.Get("Origin"))
 return err==nil && u.Scheme=="https" && strings.EqualFold(u.Host,r.Host)
}
func debugLogin(w http.ResponseWriter,r *http.Request){
 if !debugSameOrigin(r){writeJSON(w,403,map[string]string{"error":"Same-origin HTTPS required"});return}
 if !debugConfigured(){writeJSON(w,503,map[string]string{"error":"Set DEBUG_USERNAME and DEBUG_PASSWORD on Render"});return}
 r.Body=http.MaxBytesReader(w,r.Body,4096)
 var input struct{Username string;Password string}
 if json.NewDecoder(r.Body).Decode(&input)!=nil{writeJSON(w,400,map[string]string{"error":"Invalid login"});return}
 debugSessions.Lock();defer debugSessions.Unlock()
 now:=time.Now()
 if !now.Before(debugSessions.retryAt){debugSessions.failures=0;debugSessions.retryAt=now.Add(5*time.Minute)}
 if debugSessions.failures>=12{w.Header().Set("Retry-After","300");writeJSON(w,429,map[string]string{"error":"Too many attempts. Try again later."});return}
 uh,ph:=sha256.Sum256([]byte(os.Getenv("DEBUG_USERNAME"))),sha256.Sum256([]byte(os.Getenv("DEBUG_PASSWORD")))
 iu,ip:=sha256.Sum256([]byte(input.Username)),sha256.Sum256([]byte(input.Password))
 if subtle.ConstantTimeCompare(uh[:],iu[:]) & subtle.ConstantTimeCompare(ph[:],ip[:]) !=1{debugSessions.failures++;writeJSON(w,401,map[string]string{"error":"Invalid credentials"});return}
 debugSessions.failures=0
 for key,expiry:=range debugSessions.tokens{if !now.Before(expiry){delete(debugSessions.tokens,key)}}
 if len(debugSessions.tokens)>=32{for key:=range debugSessions.tokens{delete(debugSessions.tokens,key);break}}
 nonce:=make([]byte,32);if _,err:=rand.Read(nonce);err!=nil{writeJSON(w,500,map[string]string{"error":"Session creation failed"});return}
 token:=base64.RawURLEncoding.EncodeToString(nonce);expiry:=now.Add(8*time.Hour)
 debugSessions.tokens[sha256.Sum256([]byte(token))]=expiry
 http.SetCookie(w,&http.Cookie{Name:"__Host-rl_debug",Value:token,Path:"/",Secure:true,HttpOnly:true,SameSite:http.SameSiteStrictMode,Expires:expiry,MaxAge:28800})
 writeJSON(w,200,map[string]bool{"authenticated":true})
}
func debugLogout(w http.ResponseWriter,r *http.Request){
 if !debugSameOrigin(r){writeJSON(w,403,map[string]string{"error":"Same-origin HTTPS required"});return}
 if c,err:=r.Cookie("__Host-rl_debug");err==nil{debugSessions.Lock();delete(debugSessions.tokens,sha256.Sum256([]byte(c.Value)));debugSessions.Unlock()}
 http.SetCookie(w,&http.Cookie{Name:"__Host-rl_debug",Value:"",Path:"/",Secure:true,HttpOnly:true,SameSite:http.SameSiteStrictMode,MaxAge:-1})
 writeJSON(w,200,map[string]bool{"authenticated":false})
}

type perfRoute struct {
 Count uint64
 Failures uint64
 ClientErrors uint64
 Bytes uint64
 TotalMS float64
 MaxMS float64
 Recent [128]float64
}
var perfState = struct {
 sync.Mutex
 active int
 routes map[string]*perfRoute
}{routes:make(map[string]*perfRoute)}
type perfWriter struct { http.ResponseWriter; status int; bytes uint64; started time.Time }
func (w *perfWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *perfWriter) WriteHeader(status int) {
 if w.status!=0 {return}
 w.status=status
 w.Header().Add("Server-Timing",fmt.Sprintf("app;dur=%.2f",float64(time.Since(w.started))/float64(time.Millisecond)))
 w.ResponseWriter.WriteHeader(status)
}
func (w *perfWriter) Write(p []byte)(int,error) {
 if w.status==0 {w.WriteHeader(http.StatusOK)}
 n,err:=w.ResponseWriter.Write(p);w.bytes+=uint64(n);return n,err
}
func perfRouteName(path string) string {
 switch path {
 case "/", "/stats": return "Dashboard HTML"
 case "/get-skills": return "Skills API"
 case "/get-rank": return "Rank API"
 case "/mmr-history": return "History API"
 case "/internal/collect-mmr": return "History collector"
 case "/player-profile": return "Profile API"
 case "/twitch-live": return "Twitch status"
 case "/health": return "Health"
 case "/unlock-theme": return "Theme unlock"
 }
 if strings.HasPrefix(path,"/static/"){return "Frontend files"}
 if strings.HasPrefix(path,"/assets/"){return "Artwork"}
 if strings.HasPrefix(path,"/badges/"){return "Badges"}
 if strings.HasPrefix(path,"/auth/"){return "Authentication"}
 return "Other"
}
func perfMiddleware(next http.Handler) http.Handler {
 return http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  w.Header().Set("X-Content-Type-Options","nosniff")
  w.Header().Set("Referrer-Policy","strict-origin-when-cross-origin")
  w.Header().Set("Content-Security-Policy","base-uri 'self'; object-src 'none'; frame-ancestors 'self'")
  if strings.HasPrefix(r.URL.Path,"/internal/") || strings.HasPrefix(r.URL.Path,"/debug/") {w.Header().Set("Cache-Control","private, no-store")}
  if strings.HasPrefix(r.URL.Path,"/debug/") {next.ServeHTTP(w,r);return}
  start:=time.Now();pw:=&perfWriter{ResponseWriter:w,started:start}
  perfState.Lock();perfState.active++;perfState.Unlock()
  defer func(){
   elapsed:=float64(time.Since(start))/float64(time.Millisecond)
   perfState.Lock();defer perfState.Unlock();perfState.active--
   key:=perfRouteName(r.URL.Path);m:=perfState.routes[key];if m==nil {m=&perfRoute{};perfState.routes[key]=m}
   m.Recent[m.Count%128]=elapsed;m.Count++;m.TotalMS+=elapsed;m.Bytes+=pw.bytes
   if elapsed>m.MaxMS {m.MaxMS=elapsed}
   if pw.status>=500 {m.Failures++} else if pw.status>=400 {m.ClientErrors++}
  }()
  next.ServeHTTP(pw,r)
 })
}
func perfSnapshot(a *App) map[string]interface{} {
 var memory runtime.MemStats
 runtime.ReadMemStats(&memory)
 sample:=[]metrics.Sample{{Name:"/cpu/classes/total:cpu-seconds"},{Name:"/cpu/classes/idle:cpu-seconds"}}
 metrics.Read(sample)
 var cpu,capacity interface{}
 if sample[0].Value.Kind()==metrics.KindFloat64 && sample[1].Value.Kind()==metrics.KindFloat64 {
  total:=sample[0].Value.Float64();idle:=sample[1].Value.Float64();cpu=total-idle;capacity=total
 }
 routes:=make([]map[string]interface{},0)
 perfState.Lock();active:=perfState.active
 var count,failures,bytes uint64
 for name,m:=range perfState.routes {
  n:=int(m.Count);if n>len(m.Recent){n=len(m.Recent)}
  values:=append([]float64(nil),m.Recent[:n]...);sort.Float64s(values)
  p95:=0.0;if n>0 {p95=values[int(math.Ceil(float64(n)*.95))-1]}
  routes=append(routes,map[string]interface{}{"route":name,"requests":m.Count,"server_errors":m.Failures,"client_errors":m.ClientErrors,"bytes":m.Bytes,"avg_ms":m.TotalMS/float64(m.Count),"p95_ms":p95,"max_ms":m.MaxMS,"window_samples":n})
  count+=m.Count;failures+=m.Failures;bytes+=m.Bytes
 }
 perfState.Unlock()
 sort.Slice(routes,func(i,j int)bool{return routes[i]["route"].(string)<routes[j]["route"].(string)})
 cache:=map[string]interface{}{"ttl_seconds":statsTTL().Seconds(),"available":false}
 if a.stats.mu.TryLock(){
  if a.stats.snapshot!=nil {cache["available"]=true;cache["age_seconds"]=time.Since(a.stats.snapshot.fetchedAt).Seconds()}
  cache["refreshing"]=a.stats.inFlight!=nil;cache["last_refresh_failed"]=a.stats.lastErr!=nil;cache["failure_backoff_level"]=a.stats.failures;if !a.stats.retryAt.IsZero(){cache["next_retry_at"]=a.stats.retryAt.UTC()}
  cache["peak_syncing"]=a.stats.peakBusy;cache["peak_status"]=a.stats.peakStatus
  a.stats.mu.Unlock()
 }else{cache["busy"]=true}
 var connected interface{}
 var auth map[string]interface{}
 if a.mu.TryLock(){
  connected=a.rpc!=nil && a.rpc.IsConnected() && time.Now().Before(a.expiresAt)
  auth=map[string]interface{}{"epic":a.epicStatus,"bridge":a.bridgeStatus,"manual_required":a.manualRequired,"save_pending":a.persistPending}
  a.mu.Unlock()
 }
 return map[string]interface{}{"beta":true,"dependencies":dependencySnapshot(),"revision":os.Getenv("RENDER_GIT_COMMIT"),"sampled_at":time.Now().UTC(),"uptime_seconds":time.Since(perfStarted).Seconds(),"requests":count,"server_errors":failures,"bytes":bytes,"in_flight":active,"routes":routes,"go_version":runtime.Version(),"logical_cpus":runtime.NumCPU(),"gomaxprocs":runtime.GOMAXPROCS(0),"goroutines":runtime.NumGoroutine(),"heap_bytes":memory.HeapAlloc,"heap_reserved_bytes":memory.HeapSys,"runtime_sys_bytes":memory.Sys,"gc_cycles":memory.NumGC,"gc_pause_total_ms":float64(memory.PauseTotalNs)/1e6,"go_cpu_seconds":cpu,"go_capacity_seconds":capacity,"game_connected":connected,"auth":auth,"cache":cache}
}

// dashboardVisitorMode keeps owner authentication exclusive to diagnostic routes.
// The public site and read-only stats endpoints remain accessible to visitors.
func dashboardVisitorMode(path string, debugRequested, authorized bool) (className string, requiresLogin bool) {
 debugTest := path == "/debug/test"
 debugEntry := path == "/debug" || debugRequested
 if !authorized && (debugTest || debugEntry) {
  return "debug-entry login-required", true
 }
 if debugTest { return "debug-test", false }
 if debugEntry { return "debug-entry debug-authorized", false }
 return "", false
}

func main() {
	app := &App{
		egs:       rlapi.NewEGS(),
		authState: "not_authenticated",
	}
	go app.maintainAuth()

	limiter := newUnlockLimiter()
	mux := http.NewServeMux()
	if err := registerBeta(mux); err != nil {
		log.Printf("Dark Crimson beta unavailable: %v", err)
		unavailable := func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "Beta temporarily unavailable", http.StatusServiceUnavailable)
		}
		mux.HandleFunc("GET /beta", unavailable)
		mux.HandleFunc("GET /beta/", unavailable)
	}

	staticFS, err := fs.Sub(dashboardFiles, "web")
	if err != nil {
		log.Fatal(err)
	}
	staticHandler := http.FileServer(http.FS(staticFS))
 assetVersions:=make(map[string]string)
	mux.Handle("GET /static/", http.StripPrefix("/static/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Never return new bytes under a previous build's immutable key.
        if expected,ok:=assetVersions[r.URL.Path];ok && r.URL.Query().Has("v") && r.URL.Query().Get("v")!=expected {
            w.Header().Set("Cache-Control","no-store")
            http.Error(w,"Asset revision unavailable. Reload the dashboard.",http.StatusConflict)
            return
        }
		w.Header().Set("Cache-Control", "public, max-age=3600")
		staticHandler.ServeHTTP(w, r)
	})))

	dashboardHTML, err := dashboardFiles.ReadFile("web/index.html")
	if err != nil {
		log.Fatal(err)
	}
	// Content-derived URLs ensure every deployed frontend revision gets a new
	// cache key, while unchanged assets can still be served from browser cache.
	versionedHTML := string(dashboardHTML)
	for _, name := range []string{"style.css", "app.js", "rl-shield.webp", "rl-shield-padded.svg", "pwa.js"} {
		data, err := dashboardFiles.ReadFile("web/" + name)
		if err != nil {
			log.Fatal(err)
		}
		sum := sha256.Sum256(data)
		assetVersions[name]=fmt.Sprintf("%x",sum[:12])
  path := "/static/" + name
		versionedHTML = strings.ReplaceAll(versionedHTML, path, fmt.Sprintf("%s?v=%x", path, sum[:12]))
	}
	// The sign-in response omits the dashboard markup and its asset references.
	beforeMain, mainAndAfter, foundMain := strings.Cut(versionedHTML, "<main>")
	_, afterMain, foundEnd := strings.Cut(mainAndAfter, "</main>")
	if !foundMain || !foundEnd {
		log.Fatal("dashboard template is missing <main>")
	}
	loginHTML := beforeMain + afterMain
	dashboardHandler := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=UTF-8")
		w.Header().Set("Cache-Control", "no-store, max-age=0")
		className, requiresLogin := dashboardVisitorMode(r.URL.Path, r.URL.Query().Get("debug") == "1", debugAuthorized(r))
		page := versionedHTML
		if requiresLogin {
			page = strings.Replace(loginHTML, `aria-label="Owner debug login" hidden`, `aria-label="Owner debug login"`, 1)
			message := "Sign in with your owner credentials."
			if !debugConfigured() {
				message = "Owner sign-in is unavailable. Configure DEBUG_USERNAME and DEBUG_PASSWORD."
			}
			page = strings.Replace(page, `<p id="perfLoginStatus" role="status"></p>`, `<p id="perfLoginStatus" role="status">`+message+`</p>`, 1)
		}
		if className == "debug-test" && r.URL.Query().Get("safe") == "1" {
			className += " debug-safe"
		}
		if className != "" {
			page = strings.Replace(page, `<html lang="en">`, `<html lang="en" class="`+className+`">`, 1)
		}
		if r.URL.Path=="/"||r.URL.Path=="/stats"{page=pwaPageHead(page,r.URL.Query().Get("icon"))}
		_, _ = io.WriteString(w, strings.ReplaceAll(page, "{{TRACKER_URL}}", trackerURL()))
	}

	registerPWA(mux, versionedHTML)
	mux.HandleFunc("GET /", dashboardHandler)
	mux.HandleFunc("GET /stats", dashboardHandler)
	mux.HandleFunc("GET /debug", dashboardHandler)
	mux.HandleFunc("GET /debug/test", dashboardHandler)
	mux.HandleFunc("GET /player-profile", playerProfileHandler)
	mux.HandleFunc("GET /twitch-live", twitchLiveHandler)
	mux.HandleFunc("GET /debug/twitch-preview", ownerDashboardOnly(twitchLivePreviewHandler))
	mux.HandleFunc("POST /debug/twitch-preview", ownerDashboardOnly(twitchLivePreviewHandler))

	badgeFiles := http.StripPrefix("/badges/", http.FileServer(http.Dir("./badge")))
	mux.Handle("GET /badges/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/") { http.NotFound(w, r); return }
		w.Header().Set("Cache-Control", "public, max-age=86400")
		if serveSmallBadge(w, r) { return }
		badgeFiles.ServeHTTP(w, r)
	}))

	// Theme artwork (katana, backgrounds, peak-card decorations).
	mux.Handle("GET /assets/", assetsHandler())

	// Secret-key check for the hidden themes (keys live in THEME_SECRET_CODE, THEME_SECRET_CODE_NARUTO and THEME_SECRET_CODE_PURPLE).
	mux.HandleFunc("POST /unlock-theme", themeUnlockHandler(limiter))
 mux.HandleFunc("GET /theme-resets",func(w http.ResponseWriter,r *http.Request){themeResetResponse(w,http.MethodGet,"")})
 mux.HandleFunc("POST /debug/theme-resets",ownerDashboardOnly(func(w http.ResponseWriter,r *http.Request){
  if !debugSameOrigin(r){writeJSON(w,403,map[string]string{"error":"Invalid origin"});return}
  r.Body=http.MaxBytesReader(w,r.Body,1024)
  var body struct{Theme string `json:"theme"`}
  if json.NewDecoder(r.Body).Decode(&body)!=nil||(body.Theme!="all"&&body.Theme!="kaoruko"&&body.Theme!="naruto"&&body.Theme!="purple"){writeJSON(w,400,map[string]string{"error":"Invalid theme"});return}
  themeResetResponse(w,http.MethodPost,body.Theme)
 }))

	// Opt-in debug endpoint. Only aggregate, non-secret process measurements.
	mux.HandleFunc("POST /debug/login",debugLogin)
	mux.HandleFunc("POST /debug/logout",debugLogout)
	mux.HandleFunc("GET /debug/session",func(w http.ResponseWriter,r *http.Request){
	 writeJSON(w,200,map[string]bool{"configured":debugConfigured(),"authenticated":debugAuthorized(r)})
	})
	// Owner-only, on-demand capability probe. Never returns replay links or player identities.
	var matchProbeMu sync.Mutex
	var matchProbeAt time.Time
	mux.HandleFunc("GET /debug/match-history", ownerDashboardOnly(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !matchProbeMu.TryLock() {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error":"Match history probe already running"})
			return
		}
		defer matchProbeMu.Unlock()
		if time.Since(matchProbeAt) < 30*time.Second {
			w.Header().Set("Retry-After", "30")
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error":"Wait 30 seconds between probes"})
			return
		}
		if !app.mu.TryLock() {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error":"Authentication or statistics request busy; retry"})
			return
		}
		if app.rpc == nil || !app.rpc.IsConnected() || !time.Now().Before(app.expiresAt) {
			app.mu.Unlock()
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error":"No active authenticated PsyNet connection"})
			return
		}
		rpc := app.rpc
		app.mu.Unlock()
		matchProbeAt = time.Now()
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		started := time.Now()
		matches, err := rpc.GetMatchHistory(ctx)
		elapsed := time.Since(started).Milliseconds()
		if err != nil {
			category := "rpc_error"
			if ctx.Err() != nil { category = "timeout_or_cancelled" } else if strings.Contains(strings.ToLower(err.Error()), "unmarshal") { category = "response_decode_error" } else if strings.Contains(strings.ToLower(err.Error()), "permission") || strings.Contains(strings.ToLower(err.Error()), "unauthorized") || strings.Contains(strings.ToLower(err.Error()), "forbidden") { category = "access_denied" }
			writeJSON(w, http.StatusBadGateway, map[string]interface{}{"status":"failed","category":category,"duration_ms":elapsed,"replay_download_tested":false})
			return
		}
		type sample struct {
			Playlist int `json:"playlist"`
			Goals int `json:"goals"`
			Assists int `json:"assists"`
			Shots int `json:"shots"`
			Saves int `json:"saves"`
			Demolitions int `json:"demolitions"`
			Score int `json:"score"`
			ReplayURLPresent bool `json:"replay_url_present"`
		}
		samples := make([]sample, 0, 5)
		replayCount, httpsCount, trackedCount := 0, 0, 0
		for _, entry := range matches {
			hasReplay := strings.TrimSpace(entry.ReplayUrl) != ""
			if hasReplay {
				replayCount++
				if u, e := url.Parse(entry.ReplayUrl); e == nil && u.Scheme == "https" && u.Host != "" { httpsCount++ }
			}
			for _, player := range entry.Match.Players {
				if rankPlayerID == "" || player.PlayerID != rankPlayerID { continue }
				trackedCount++
				if len(samples) < 5 { samples = append(samples, sample{entry.Match.Playlist,player.Goals,player.Assists,player.Shots,player.Saves,player.Demolishes,player.Score,hasReplay}) }
				break
			}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"status":"ok","duration_ms":elapsed,"match_count":len(matches),
			"replay_url_count":replayCount,"https_replay_url_count":httpsCount,
			"tracked_player_match_count":trackedCount,"tracked_player_samples":samples,
			"replay_download_tested":false,
			"note":"Typed statistics may default to zero when upstream fields are absent; URL presence does not prove download access.",
		})
	}))
 mux.HandleFunc("GET /debug/history-integrity",ownerDashboardOnly(func(w http.ResponseWriter,r *http.Request){
  base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
  secret:=os.Getenv("AUTH_BRIDGE_SECRET")
  if base==""||secret==""||rankPlayerID==""{writeJSON(w,503,map[string]string{"error":"History integrity bridge not configured"});return}
  ctx,cancel:=context.WithTimeout(r.Context(),8*time.Second);defer cancel()
  req,err:=http.NewRequestWithContext(ctx,http.MethodGet,base+"/internal/history-integrity?player_id="+url.QueryEscape(rankPlayerID),nil)
  if err!=nil{writeJSON(w,503,map[string]string{"error":"History integrity unavailable"});return}
  req.Header.Set("Authorization","Bearer "+secret)
  resp,err:=bridgeClient.Do(req)
  if err!=nil{writeJSON(w,503,map[string]string{"error":"History integrity unavailable"});return}
  defer resp.Body.Close()
  if resp.StatusCode!=200{writeJSON(w,503,map[string]string{"error":fmt.Sprintf("History integrity bridge HTTP %d",resp.StatusCode)});return}
  var data struct {
   Success bool `json:"success"`
   SampledAt int64 `json:"sampled_at"`
   Summary struct {Total int64 `json:"total"`;Oldest *int64 `json:"oldest"`;Newest *int64 `json:"newest"`;InvalidRows int64 `json:"invalid_rows"`;InvalidConfirmations int64 `json:"invalid_confirmations"`;UnknownSeasonRows int64 `json:"unknown_season_rows"`} `json:"summary"`
   SuspiciousCounters *int64 `json:"suspicious_counters"`
   ConfirmedResetIntervals *int64 `json:"confirmed_reset_intervals"`
   ProbableResetIntervals *int64 `json:"probable_reset_intervals"`
   SeasonCoverage *struct {
    CalendarSeason24 int64 `json:"calendar_season24"`
    CalendarSeason25 int64 `json:"calendar_season25"`
    TransitionUnknown int64 `json:"transition_unknown"`
    RemainingUnknown int64 `json:"remaining_unknown"`
   } `json:"season_coverage"`
   CounterDetails []struct {
    PlaylistID int `json:"playlist_id"`
    MatchesPlayed int64 `json:"matches_played"`
    Season *string `json:"season"`
    ObservedAt int64 `json:"observed_at"`
    MMR float64 `json:"mmr"`
    Previous int64 `json:"previous"`
    PriorSeason *string `json:"prior_season"`
    PriorAt int64 `json:"prior_at"`
    PriorMMR float64 `json:"prior_mmr"`
    Reason string `json:"reason"`
   } `json:"counter_details"`
   DuplicateTimestampRows int64 `json:"duplicate_timestamp_rows"`
   Playlists []struct{PlaylistID int `json:"playlist_id"`;Total int64 `json:"total"`;Newest *int64 `json:"newest"`} `json:"playlists"`
  }
  if json.NewDecoder(io.LimitReader(resp.Body,16384)).Decode(&data)!=nil||!data.Success{writeJSON(w,503,map[string]string{"error":"Invalid history integrity response"});return}
  writeJSON(w,200,data)
 }))
 mux.HandleFunc("GET /debug/collector-health",ownerDashboardOnly(func(w http.ResponseWriter,r *http.Request){
  base:=strings.TrimSuffix(strings.TrimRight(os.Getenv("AUTH_BRIDGE_URL"),"/"),"/internal/auth")
  secret:=os.Getenv("AUTH_BRIDGE_SECRET")
  if base==""||secret=="" {writeJSON(w,503,map[string]string{"error":"Collector health bridge not configured"});return}
  ctx,cancel:=context.WithTimeout(r.Context(),5*time.Second);defer cancel()
  req,err:=http.NewRequestWithContext(ctx,http.MethodGet,base+"/internal/collector-health",nil)
  if err!=nil {writeJSON(w,503,map[string]string{"error":"Collector health unavailable"});return}
  req.Header.Set("Authorization","Bearer "+secret)
  resp,err:=bridgeClient.Do(req)
  if err!=nil {writeJSON(w,503,map[string]string{"error":"Collector health unavailable"});return}
  defer resp.Body.Close()
  if resp.StatusCode!=200 {writeJSON(w,503,map[string]string{"error":fmt.Sprintf("Collector health bridge HTTP %d",resp.StatusCode)});return}
  var data struct {Success bool `json:"success"`;Collectors []struct{Failures []struct{At int64 `json:"at"`;Status string `json:"status"`} `json:"failures"`;Name string `json:"name"`;LastAttempt *int64 `json:"last_attempt"`;LastSuccess *int64 `json:"last_success"`;Status string `json:"status"`;ConsecutiveFailures int `json:"consecutive_failures"`} `json:"collectors"`;SampledAt int64 `json:"sampled_at"`}
  if json.NewDecoder(io.LimitReader(resp.Body,16384)).Decode(&data)!=nil||!data.Success{writeJSON(w,503,map[string]string{"error":"Invalid collector health response"});return}
  writeJSON(w,200,data)
 }))
	mux.HandleFunc("GET /debug/performance",func(w http.ResponseWriter,r *http.Request){
	 if !debugAuthorized(r){writeJSON(w,401,map[string]string{"error":"Debug login required"});return}
	 writeJSON(w,http.StatusOK,perfSnapshot(app))
	})
).MatchString(healthGameBuild) {
		healthGameBuild = "unknown"
	}
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		if !app.mu.TryLock() {
			writeJSON(w, http.StatusOK, map[string]interface{}{"online": true, "authenticated": nil, "busy": true, "game_build": healthGameBuild})
			return
		}
		connected := app.rpc != nil && app.rpc.IsConnected() && time.Now().Before(app.expiresAt)
		app.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]interface{}{"online": true, "authenticated": connected, "game_build": healthGameBuild})
	})

	mux.HandleFunc("GET /auth/start", adminOnly(func(w http.ResponseWriter, r *http.Request) {
		app.mu.Lock()
		if app.authState == "processing" || app.authState == "starting" {
			app.mu.Unlock()
			writeJSON(w, http.StatusConflict, map[string]string{"error": "Authorization already in progress"})
			return
		}
		app.authState = "starting"
		app.deviceAuthResult = "starting"
		app.device = nil
		app.mu.Unlock()
		device, err := app.egs.AuthenticateWithDevice()
		app.mu.Lock()
		if err != nil {
			app.authState = "failed"
			app.authError = "Could not start device authorization"
			app.deviceAuthResult = "start_failed"
			app.mu.Unlock()
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Could not start device authorization"})
			return
		}
		app.device = device
		app.deviceDeadline = time.Now().Add(time.Duration(device.ExpiresIn)*time.Second)
		app.authState = "awaiting_authorization"
		app.deviceAuthResult = "awaiting_authorization"
		app.authError = ""
		app.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"verification_url": device.VerificationURI,
			"user_code":        device.UserCode,
			"expires_in":       device.ExpiresIn,
		})
	}))

	mux.HandleFunc("POST /auth/complete", adminOnly(func(w http.ResponseWriter, r *http.Request) {
		app.mu.Lock()
		device := app.device
		if device == nil || app.authState != "awaiting_authorization" || time.Now().After(app.deviceDeadline) {
			app.mu.Unlock()
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Start authentication first"})
			return
		}
		app.authState = "processing"
		app.deviceAuthResult = "processing"
		deadline := app.deviceDeadline
		app.mu.Unlock()

		go func() {
			ctx,cancel := context.WithDeadline(context.Background(),deadline)
			defer cancel()
			token, err := app.egs.WaitForDeviceAuthorizationContext(ctx,device)
			app.mu.Lock()
			defer app.mu.Unlock()
			app.device = nil
			if err != nil {
    app.deviceAuthResult=rlapi.DeviceAuthorizationFailureCode(err)
    log.Printf("Device authorization failed; cause=%s",app.deviceAuthResult)
    app.authState="recovering"
    app.authError="Device authorization failed: "+app.deviceAuthResult
    return
   }
   if app.accountID!="" && token.AccountID!=app.accountID{
    app.deviceAuthResult="account_mismatch"
    app.authState="recovering"
    app.authError="Authorize the existing Epic account"
    return
   }
   if err=app.installTokenLocked(token);err!=nil{
    app.deviceAuthResult="invalid_token_response"
    app.authState="recovering"
    app.authError="Device authorization returned incomplete credentials"
    return
   }
   app.deviceAuthResult="authorized"
   log.Print("Device authorization completed")
			app.authState = "recovering"
			app.authFailures = 0
			app.authRetry = time.Time{}
			_ = app.ensureAuthLocked()
		}()
		writeJSON(w, http.StatusOK, map[string]string{"status": "processing"})
	}))

	mux.HandleFunc("GET /auth/status", adminOnly(func(w http.ResponseWriter, r *http.Request) {
		app.mu.Lock()
		defer app.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"status": app.authState, "error": app.authError,
			"epic": app.epicStatus, "psynet": app.psyStatus, "bridge": app.bridgeStatus,
			"connected": app.rpc != nil && app.rpc.IsConnected(),
			"token_save_pending": app.persistPending, "manual_required": app.manualRequired,
			"device_authorization": app.deviceAuthResult,
			"expires_at": app.expiresAt, "retry_at": app.authRetry,
		})
	}))

 mux.HandleFunc("POST /internal/collect-mmr", func(w http.ResponseWriter,r *http.Request) {
  secret := os.Getenv("AUTH_BRIDGE_SECRET")
  if secret == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+secret)) != 1 {
   writeJSON(w,http.StatusUnauthorized,map[string]string{"error":"Unauthorized"}); return
  }
  snapshot, stale, err := app.sharedStats(r.Context())
  if err != nil || stale || snapshot.fetchedAt.After(time.Now()) || time.Since(snapshot.fetchedAt)>90*time.Second {
   writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Fresh stats unavailable"}); return
  }
  records := make([]map[string]interface{},0,3)
  season := currentSeason(snapshot.fetchedAt)
  for _, skill := range snapshot.skills {
   if skill.Playlist != 10 && skill.Playlist != 11 && skill.Playlist != 13 { continue }
   mmr := math.Round(skill.MMR*20+100)
   if skill.Tier<0 || skill.Tier>22 || math.IsNaN(mmr) || math.IsInf(mmr,0) || mmr<0 || mmr>10000 { continue }
   records=append(records,map[string]interface{}{
    "playlist_id":skill.Playlist, "mmr":int(mmr), "raw_mmr":skill.MMR,
    "tier":skill.Tier, "division":skill.Division, "matches_played":skill.MatchesPlayed,
    "win_streak":skill.WinStreak, "placement_matches":skill.PlacementMatchesPlayed,
    "season":season, "mu":skill.Mu, "sigma":skill.Sigma,
    "reward_level":snapshot.rewards.SeasonLevel, "reward_wins":snapshot.rewards.SeasonLevelWins,
   })
  }
  if len(records)!=3 { writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"Incomplete competitive records"}); return }
  data,err := historyBridge(http.MethodPost,map[string]interface{}{"player_id":rankPlayerID,"records":records,"observed_at":snapshot.fetchedAt.Unix()})
  var ack struct {Success bool; Confirmed int; Changed *int}
  if err != nil || json.Unmarshal(data,&ack)!=nil || !ack.Success || ack.Confirmed!=3 || ack.Changed==nil || *ack.Changed<0 || *ack.Changed>3 { log.Print("MMR history collection unconfirmed"); writeJSON(w,http.StatusBadGateway,map[string]string{"error":"History write failed"}); return }
  w.Header().Set("Content-Type","application/json"); w.Header().Set("Cache-Control","no-store"); _,_=w.Write(data)
 })
 mux.HandleFunc("GET /leaderboard",app.leaderboardHandler)
 mux.HandleFunc("GET /rank-distribution",distributionPublicHandler)
 mux.HandleFunc("GET /rank-distribution/model",rankModelHandler)
 mux.HandleFunc("POST /debug/rank-distribution/import",ownerDashboardOnly(distributionImportHandler))
 mux.HandleFunc("GET /debug/ballchasing",ownerDashboardOnly(ballchasingDebugHandler))
 mux.HandleFunc("POST /debug/ballchasing",ownerDashboardOnly(ballchasingDebugHandler))
 mux.HandleFunc("GET /debug/rank-distribution",ownerDashboardOnly(distributionDebugHandler))
 mux.HandleFunc("POST /debug/rank-distribution",ownerDashboardOnly(distributionDebugHandler))
 mux.HandleFunc("GET /ranking-history",rankingReadHandler("/internal/ranking-snapshot"))
 mux.HandleFunc("POST /internal/collect-rankings",app.collectRankingSnapshots)
 mux.HandleFunc("GET /leaderboard/steam-avatar",boardAvatarHandler)
 mux.HandleFunc("GET /season",func(w http.ResponseWriter,r *http.Request){
  season:=currentSeason(time.Now().UTC())
  w.Header().Set("Cache-Control","no-store")
  writeJSON(w,http.StatusOK,map[string]string{"season":season})
 })
 mux.HandleFunc("GET /mmr-history",func(w http.ResponseWriter,r *http.Request){
  var page interface{}
  if r.URL.Query().Has("cursor") {
   cursor:=r.URL.Query().Get("cursor")
   if len(cursor)>50 || strings.Trim(cursor,"0123456789.")!="" {writeJSON(w,400,map[string]string{"error":"Invalid cursor"});return}
   page=cursor
  }
  if r.URL.Query().Has("from")||r.URL.Query().Has("to"){
   query:=r.URL.Query()
   from,to:=query.Get("from"),query.Get("to")
   a,ae:=strconv.ParseInt(from,10,64);b,be:=strconv.ParseInt(to,10,64)
   cursor:=query.Get("cursor")
   if ae!=nil||be!=nil||len(from)>10||len(to)>10||strings.Trim(from,"0123456789")!=""||strings.Trim(to,"0123456789")!=""||a<=0||b<a||b-a>366*86400 {writeJSON(w,400,map[string]string{"error":"Invalid range"});return}
   if cursor!="" {
    parts:=strings.Split(cursor,".")
    if len(parts)!=3 {writeJSON(w,400,map[string]string{"error":"Invalid range cursor"});return}
    values:=make([]int64,3)
    for i,v:=range parts {n,e:=strconv.ParseInt(v,10,64);if e!=nil||n<0||n>9007199254740991||len(v)>16||strings.Trim(v,"0123456789")!=""{writeJSON(w,400,map[string]string{"error":"Invalid range cursor"});return};values[i]=n}
    if values[0]<a||values[0]>b||values[1]>values[2]{writeJSON(w,400,map[string]string{"error":"Invalid range cursor"});return}
   }
   page=url.Values{"from":{from},"to":{to},"cursor":{cursor}}
  }
  data,err:=historyBridge(http.MethodGet,page)
  if err!=nil {writeJSON(w,http.StatusServiceUnavailable,map[string]string{"error":"History unavailable"});return}
  writeHistoryResponse(w,r,data)
 })

	mux.HandleFunc("GET /get-skills", func(w http.ResponseWriter, r *http.Request) {
		phaseStart:=time.Now()
		snapshot, stale, err := app.sharedStats(r.Context())
		w.Header().Set("Server-Timing",fmt.Sprintf("stats;dur=%.2f",float64(time.Since(phaseStart))/float64(time.Millisecond)))
		if err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Player statistics temporarily unavailable"})
			return
		}
		response := make(map[string]json.RawMessage, len(snapshot.response)+3)
		for key, value := range snapshot.response { response[key] = value }
		peaks, peakStatus := app.cachedPeaks(snapshot)
		response["HistoricalPeaksStatus"], _ = json.Marshal(peakStatus)
		peaksJSON, _ := json.Marshal(peaks)
		response["HistoricalPeaks"] = peaksJSON
		response["StatsFetchedAt"], _ = json.Marshal(snapshot.fetchedAt)
		response["StatsStale"], _ = json.Marshal(stale)
		writeJSON(w, http.StatusOK, response)
	})

	mux.HandleFunc("GET /get-rank", func(w http.ResponseWriter, r *http.Request) {
		snapshot, stale, err := app.sharedStats(r.Context())
		if err != nil {
			writeText(w, http.StatusServiceUnavailable, "Rank unavailable: statistics temporarily unavailable")
			return
		}
		var ones, twos rlapi.Skill
		foundOnes, foundTwos := false, false
		for _, skill := range snapshot.skills {
			switch skill.Playlist {
			case 10:
				ones, foundOnes = skill, true
			case 11:
				twos, foundTwos = skill, true
			}
		}
		onesText, twosText := "Unavailable", "Unavailable"
		if foundOnes {
			onesText = formatRank(ones)
		}
		if foundTwos {
			twosText = formatRank(twos)
		}
		message := fmt.Sprintf("1s: %s | 2s: %s", onesText, twosText)
		if stale { message += " (cached; live update unavailable)" }
		writeText(w, http.StatusOK, message)
	})

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	log.Printf("Rocket League API listening on port %s", port)
	log.Fatal(http.ListenAndServe(":"+port, perfMiddleware(mux)))
}

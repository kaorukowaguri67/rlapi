package main

import (
	"context"
	"encoding/json"
	"errors"
	"html/template"
	"io"
	"math"
	"sort"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var replayOwnerPattern = regexp.MustCompile("^(legacy|[a-f0-9]{32})$")
var replayHashPattern = regexp.MustCompile("^[a-f0-9]{64}$")
var replayCursorPattern = regexp.MustCompile("^[0-9]{1,15}:[a-f0-9]{64}$")
var replayReadGate = make(chan struct{}, 2)
var replayHTTP = &http.Client{
	Timeout: 15 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	Transport: &http.Transport{MaxIdleConns: 2, MaxIdleConnsPerHost: 2, IdleConnTimeout: 30*time.Second, TLSHandshakeTimeout: 5*time.Second},
}
type replayConfig struct { origin *url.URL; owner, token string }
func configuredReplay() (replayConfig,error) {
	u,err:=url.Parse(os.Getenv("REPLAY_ENGINE_URL"))
	owner,token:=os.Getenv("REPLAY_OWNER_ID"),os.Getenv("REPLAY_READ_TOKEN")
	if err!=nil||u==nil||u.Scheme!="https"||u.Host!="rl-replay-engine-render-test.onrender.com"||u.User!=nil||u.RawQuery!=""||u.ForceQuery||u.Fragment!=""||(u.Path!=""&&u.Path!="/")||!replayOwnerPattern.MatchString(owner)||len(token)<32||len(token)>512||strings.IndexFunc(token,func(r rune)bool{return r<33||r>126})>=0 {
		return replayConfig{},errors.New("replay integration unavailable")
	}
	return replayConfig{u,owner,token},nil
}
type replayRow struct {
	Hash string `json:"sha256"`
	Committed int64 `json:"committed_at"`
	Map *string `json:"map"`
	Category *string `json:"queue_category"`
	Blue *int `json:"blue_score"`
	Orange *int `json:"orange_score"`
}
type replayPage struct {
	Schema int `json:"schema_version"`
	Owner string `json:"owner"`
	Items []replayRow `json:"items"`
	Next *string `json:"next_cursor"`
}
type replayPlayer struct {
	Name *string `json:"name"`
	Team *int `json:"team"`
	Score *int `json:"score"`
	Goals *int `json:"goals"`
	Assists *int `json:"assists"`
	Saves *int `json:"saves"`
	Shots *int `json:"shots"`
}
type replayDetail struct {
	Schema int `json:"schema_version"`
	Hash string `json:"sha256"`
	Map *string `json:"map"`
	Category *string `json:"queue_category"`
	Blue *int `json:"blue_score"`
	Orange *int `json:"orange_score"`
	Players []replayPlayer `json:"players"`
}
func replayCategory(s string) bool {
	switch s {case "all","ranked","casual","other","unknown":return true};return false
}
func replayFetch(ctx context.Context,client *http.Client,c replayConfig,path string,q url.Values,dst any) error {
	u:=*c.origin;u.Path=path;u.RawPath="";u.RawQuery=q.Encode()
	req,err:=http.NewRequestWithContext(ctx,http.MethodGet,u.String(),nil);if err!=nil{return err}
	req.Header.Set("Authorization","Bearer "+c.token)
	req.Header.Set("Accept","application/json")
	res,err:=client.Do(req);if err!=nil{return errors.New("upstream unavailable")};defer res.Body.Close()
	if res.StatusCode!=http.StatusOK{return errors.New("upstream rejected request")}
	const max=256*1024
	b,err:=io.ReadAll(io.LimitReader(res.Body,max+1));if err!=nil||len(b)>max{return errors.New("invalid upstream response")}
	return json.Unmarshal(b,dst)
}
func replayList(ctx context.Context,client *http.Client,c replayConfig,category,cursor string)(replayPage,error){
	if !replayCategory(category)||(cursor!=""&&!replayCursorPattern.MatchString(cursor)){return replayPage{},errors.New("invalid filter")}
	q:=url.Values{"limit":{"20"},"category":{category}}
	if cursor!=""{q.Set("cursor",cursor)}
	var page replayPage
	if err:=replayFetch(ctx,client,c,"/v1/history/"+c.owner,q,&page);err!=nil{return page,err}
	if page.Schema!=1||page.Owner!=c.owner||len(page.Items)>20||(page.Next!=nil&&!replayCursorPattern.MatchString(*page.Next)){return replayPage{},errors.New("invalid history")}
	for _,row:=range page.Items{if !replayHashPattern.MatchString(row.Hash)||row.Committed<0{return replayPage{},errors.New("invalid replay row")}}
	return page,nil
}
func replayInfo(ctx context.Context,client *http.Client,c replayConfig,hash string)(replayDetail,error){
	if !replayHashPattern.MatchString(hash){return replayDetail{},errors.New("invalid replay")}
	path:="/v1/users/"+c.owner+"/replays/"+hash
	if c.owner=="legacy"{path="/v1/replays/"+hash}
	var d replayDetail
	err:=replayFetch(ctx,client,c,path,url.Values{},&d)
	if err!=nil{return d,err}
	if d.Schema!=1||d.Hash!=hash||len(d.Players)>64{return replayDetail{},errors.New("invalid replay detail")}
	return d,nil
}
func replayString(s *string)string{if s==nil||*s==""{return "Unknown"};return *s}
func replayInt(n *int)string{if n==nil{return "—"};return strconv.Itoa(*n)}
func replayDate(ms int64)string{return time.UnixMilli(ms).UTC().Format("2006-01-02 15:04 UTC")}
var replayTemplate=template.Must(template.New("matches").Funcs(template.FuncMap{"str":replayString,"int":replayInt,"date":replayDate}).Parse(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dark Crimson | Match history</title><style>
:root{color-scheme:dark;font-family:system-ui,sans-serif;background:#100c12;color:#eee}body{max-width:900px;margin:auto;padding:24px}h1{font-size:26px}a{color:#f39ab0}nav,form{display:flex;gap:12px;align-items:center;flex-wrap:wrap}select,button{font:inherit;color:inherit;background:#241923;border:1px solid #704154;border-radius:6px;padding:9px}table{width:100%;border-collapse:collapse;margin:18px 0}th,td{text-align:left;padding:10px;border-bottom:1px solid #382735}th{color:#e4a0b2}small,p{color:#b8a8b4}.scroll{overflow-x:auto}.score{font-size:30px;font-weight:700}a:focus,button:focus,select:focus{outline:2px solid #f39ab0}
</style><body><nav><a href="/">Dashboard</a><a href="/debug">Owner workspace</a><a href="/beta/matches">Matches</a></nav>
{{if .Detail}}<h1>{{str .Detail.Map}}</h1><p>{{str .Detail.Category}} · saved replay</p><div class="score">{{int .Detail.Blue}} : {{int .Detail.Orange}}</div><h2>Recorded scoreboard</h2><p>Final values from the replay header. This roster may differ from all participants observed during playback.</p><div class="scroll"><table><thead><tr><th>Player</th><th>Team</th><th>Score</th><th>Goals</th><th>Assists</th><th>Saves</th><th>Shots</th></tr></thead><tbody>{{range .Detail.Players}}<tr><td>{{str .Name}}</td><td>{{int .Team}}</td><td>{{int .Score}}</td><td>{{int .Goals}}</td><td>{{int .Assists}}</td><td>{{int .Saves}}</td><td>{{int .Shots}}</td></tr>{{else}}<tr><td colspan="7">No player stats in replay header.</td></tr>{{end}}</tbody></table></div><p><a href="/beta/matches/{{.Detail.Hash}}?analysis=1">Advanced gameplay statistics</a> · <a href="/beta/recorded/{{.Detail.Hash}}">Watch recorded replay (2D / 3D)</a></p><a href="/beta/matches">Back to history</a>
{{else}}<h1>Match history</h1><p>Private uploaded replays. Date is server ingestion time, not necessarily match time.</p><form action="/beta/matches" method="get"><label for="cat">Category</label><select id="cat" name="category"><option value="all" {{if eq .Category "all"}}selected{{end}}>All</option><option value="ranked" {{if eq .Category "ranked"}}selected{{end}}>Ranked</option><option value="casual" {{if eq .Category "casual"}}selected{{end}}>Casual</option><option value="other" {{if eq .Category "other"}}selected{{end}}>Other</option><option value="unknown" {{if eq .Category "unknown"}}selected{{end}}>Unknown</option></select><button>Filter</button></form><div class="scroll"><table><thead><tr><th>Uploaded</th><th>Map</th><th>Mode</th><th>Score</th><th></th></tr></thead><tbody>{{range .Page.Items}}<tr><td>{{date .Committed}}</td><td>{{str .Map}}</td><td>{{str .Category}}</td><td>{{int .Blue}} : {{int .Orange}}</td><td><a href="/beta/matches/{{.Hash}}">Details</a></td></tr>{{else}}<tr><td colspan="5">No uploaded matches for this filter.</td></tr>{{end}}</tbody></table></div>{{if .Next}}<a href="{{.Next}}">Older matches</a>{{end}}{{end}}</body></html>`))
func replayView(w http.ResponseWriter,r *http.Request){
	w.Header().Set("Cache-Control","no-store")
	w.Header().Set("X-Content-Type-Options","nosniff")
	w.Header().Set("Referrer-Policy","no-referrer")
	w.Header().Set("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
	if !debugAuthorized(r){http.Redirect(w,r,"/debug",http.StatusSeeOther);return}
	c,err:=configuredReplay();if err!=nil{writeText(w,503,"Replay receiver is not configured.");return}
	select{case replayReadGate<-struct{}{}:defer func(){<-replayReadGate}();default:writeText(w,429,"Replay history busy. Retry.");return}
	category:=r.URL.Query().Get("category");if category==""{category="all"}
	cursor:=r.URL.Query().Get("cursor")
	if !replayCategory(category)||(cursor!=""&&!replayCursorPattern.MatchString(cursor)){writeText(w,400,"Invalid history filter.");return}
	type view struct{Page replayPage; Detail *replayDetail; Category,Next string}
	v:=view{Category:category}
	if hash:=r.PathValue("hash");hash!=""{
		if !replayHashPattern.MatchString(hash){writeText(w,400,"Invalid replay ID.");return}
		if r.URL.Query().Get("analysis")=="1"{replayAnalysisView(w,r,c,hash);return}
		d,e:=replayInfo(r.Context(),replayHTTP,c,hash);if e!=nil{writeText(w,503,"Replay detail unavailable.");return};v.Detail=&d
	}else{
		page,e:=replayList(r.Context(),replayHTTP,c,category,cursor);if e!=nil{writeText(w,503,"Match history unavailable.");return};v.Page=page
		if page.Next!=nil{v.Next="/beta/matches?"+url.Values{"category":{category},"cursor":{*page.Next}}.Encode()}
	}
	w.Header().Set("Content-Type","text/html; charset=utf-8")
	_ = replayTemplate.Execute(w,v)
}

type analysisMetrics map[string]map[string]float64
type analysisSlot struct { Slot int; Metrics analysisMetrics }
type replayAnalysis struct {
	Schema int `json:"schema_version"`
	Hash string `json:"sha256"`
	Analyzer string
	Match analysisMetrics
	Teams map[string]analysisMetrics
	Players []analysisSlot
}
type analysisRow struct{Group,Metric,Value string}
type analysisSection struct{Title string;Rows []analysisRow}
func analysisRows(metrics analysisMetrics) []analysisRow {
	out:=[]analysisRow{}
	for module,fields:=range metrics{
		for metric,value:=range fields{
			if math.IsNaN(value)||math.IsInf(value,0)||value<0||value>1e12||len(out)>=256{continue}
			out=append(out,analysisRow{strings.ReplaceAll(module,"_"," "),strings.ReplaceAll(metric,"_"," "),strconv.FormatFloat(value,'f',2,64)})
		}
	}
	sort.Slice(out,func(i,j int)bool{if out[i].Group==out[j].Group{return out[i].Metric<out[j].Metric};return out[i].Group<out[j].Group})
	return out
}
func replayAnalysisView(w http.ResponseWriter,r *http.Request,c replayConfig,hash string){
	var a replayAnalysis
	if e:=replayFetch(r.Context(),replayHTTP,c,"/v1/analysis/"+c.owner+"/"+hash,url.Values{},&a);e!=nil{
		writeText(w,503,"Advanced analysis is not available yet. Return to match history and try after the server analysis job completes.");return
	}
	if a.Schema!=1||a.Hash!=hash||a.Analyzer!="subtr-actor-1.0.0"||len(a.Players)==0||len(a.Players)>64{writeText(w,503,"Invalid analysis response.");return}
	sections:=[]analysisSection{{"Match",analysisRows(a.Match)},{"Blue team",analysisRows(a.Teams["blue"])},{"Orange team",analysisRows(a.Teams["orange"])}}
	for i,p:=range a.Players{if p.Slot!=i+1{writeText(w,503,"Invalid analysis slots.");return};sections=append(sections,analysisSection{"Analytics player slot "+strconv.Itoa(p.Slot),analysisRows(p.Metrics)})}
	w.Header().Set("Content-Type","text/html; charset=utf-8")
	_ = analysisTemplate.Execute(w,struct{Hash string;Sections []analysisSection}{hash,sections})
}
var analysisTemplate=template.Must(template.New("analysis").Parse(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dark Crimson | Advanced analytics</title><style>
:root{color-scheme:dark;background:#100c12;color:#eee;font:16px system-ui}body{max-width:960px;margin:auto;padding:22px}a{color:#f39ab0}p{color:#b8a8b4}details{border:1px solid #49313e;border-radius:8px;padding:12px;margin:12px 0}summary{cursor:pointer;color:#e4a0b2;font-weight:600}table{width:100%;border-collapse:collapse;margin-top:12px}td,th{padding:8px;text-align:left;border-bottom:1px solid #382735}td:last-child{text-align:right;font-variant-numeric:tabular-nums}th{color:#b8a8b4}
</style><body><nav><a href="/beta/matches/{{.Hash}}">Back to replay</a> · <a href="/beta/matches">All matches</a></nav><h1>Advanced gameplay analytics</h1><p>Derived from recorded replay frames. Values use analyzer native units; mechanics are detections, not official game awards. Network-derived core scores can differ from the recorded scoreboard; use the recorded scoreboard for final match results. Analytics include all observed participants, including partial-match participants. Player slots are anonymous and cannot be matched to names on the scoreboard or to playback slots by index. Missing values are not displayed.</p>{{range .Sections}}<details><summary>{{.Title}}</summary><table><thead><tr><th>Category</th><th>Metric</th><th>Value</th></tr></thead><tbody>{{range .Rows}}<tr><td>{{.Group}}</td><td>{{.Metric}}</td><td>{{.Value}}</td></tr>{{else}}<tr><td colspan="3">No available metrics.</td></tr>{{end}}</tbody></table></details>{{end}}</body></html>`))

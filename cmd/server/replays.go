package main

import (
	"context"
	"encoding/json"
	"errors"
	"html/template"
	"io"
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
	if err!=nil||u==nil||u.Scheme!="https"||u.Hostname()==""||u.User!=nil||u.RawQuery!=""||u.ForceQuery||u.Fragment!=""||(u.Path!=""&&u.Path!="/")||!replayOwnerPattern.MatchString(owner)||len(token)<32||len(token)>512||strings.IndexFunc(token,func(r rune)bool{return r<33||r>126})>=0 {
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
</style><body><nav><a href="/">Dashboard</a><a href="/debug">Owner workspace</a><a href="/matches">Matches</a></nav>
{{if .Detail}}<h1>{{str .Detail.Map}}</h1><p>{{str .Detail.Category}} · saved replay</p><div class="score">{{int .Detail.Blue}} : {{int .Detail.Orange}}</div><div class="scroll"><table><thead><tr><th>Player</th><th>Team</th><th>Score</th><th>Goals</th><th>Assists</th><th>Saves</th><th>Shots</th></tr></thead><tbody>{{range .Detail.Players}}<tr><td>{{str .Name}}</td><td>{{int .Team}}</td><td>{{int .Score}}</td><td>{{int .Goals}}</td><td>{{int .Assists}}</td><td>{{int .Saves}}</td><td>{{int .Shots}}</td></tr>{{else}}<tr><td colspan="7">No player stats in replay header.</td></tr>{{end}}</tbody></table></div><a href="/matches">Back to history</a>
{{else}}<h1>Match history</h1><p>Private uploaded replays. Date is server ingestion time, not necessarily match time.</p><form action="/matches" method="get"><label for="cat">Category</label><select id="cat" name="category"><option value="all" {{if eq .Category "all"}}selected{{end}}>All</option><option value="ranked" {{if eq .Category "ranked"}}selected{{end}}>Ranked</option><option value="casual" {{if eq .Category "casual"}}selected{{end}}>Casual</option><option value="other" {{if eq .Category "other"}}selected{{end}}>Other</option><option value="unknown" {{if eq .Category "unknown"}}selected{{end}}>Unknown</option></select><button>Filter</button></form><div class="scroll"><table><thead><tr><th>Uploaded</th><th>Map</th><th>Mode</th><th>Score</th><th></th></tr></thead><tbody>{{range .Page.Items}}<tr><td>{{date .Committed}}</td><td>{{str .Map}}</td><td>{{str .Category}}</td><td>{{int .Blue}} : {{int .Orange}}</td><td><a href="/matches/{{.Hash}}">Details</a></td></tr>{{else}}<tr><td colspan="5">No uploaded matches for this filter.</td></tr>{{end}}</tbody></table></div>{{if .Next}}<a href="{{.Next}}">Older matches</a>{{end}}{{end}}</body></html>`))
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
		d,e:=replayInfo(r.Context(),replayHTTP,c,hash);if e!=nil{writeText(w,503,"Replay detail unavailable.");return};v.Detail=&d
	}else{
		page,e:=replayList(r.Context(),replayHTTP,c,category,cursor);if e!=nil{writeText(w,503,"Match history unavailable.");return};v.Page=page
		if page.Next!=nil{v.Next="/matches?"+url.Values{"category":{category},"cursor":{*page.Next}}.Encode()}
	}
	w.Header().Set("Content-Type","text/html; charset=utf-8")
	_ = replayTemplate.Execute(w,v)
}

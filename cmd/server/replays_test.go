package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestReplayHistoryScope(t *testing.T) {
	owner:=strings.Repeat("a",32)
	hash:=strings.Repeat("b",64)
	token:=strings.Repeat("c",64)
	s:=httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
		if r.Header.Get("Authorization")!="Bearer "+token {t.Error("missing server-side authorization")}
		switch r.URL.Path {
		case "/v1/history/"+owner:
			if r.URL.Query().Get("category")!="ranked" {t.Error("filter not forwarded")}
			fmt.Fprintf(w,"{\"schema_version\":1,\"owner\":%q,\"items\":[{\"sha256\":%q,\"committed_at\":100,\"queue_category\":\"ranked\"}],\"next_cursor\":null}",owner,hash)
		case "/v1/users/"+owner+"/replays/"+hash:
			fmt.Fprintf(w,"{\"schema_version\":1,\"sha256\":%q,\"players\":[{\"name\":\"<script>alert(1)</script>\"}]}",hash)
		default:t.Error("unexpected upstream path");w.WriteHeader(404)
		}
	}))
	defer s.Close()
	u,_:=url.Parse(s.URL)
	c:=replayConfig{u,owner,token}
	page,err:=replayList(context.Background(),s.Client(),c,"ranked","")
	if err!=nil||len(page.Items)!=1||page.Items[0].Hash!=hash{t.Fatalf("history: %v",err)}
	if _,err:=replayList(context.Background(),s.Client(),c,"bad","");err==nil{t.Fatal("bad filter accepted")}
	d,err:=replayInfo(context.Background(),s.Client(),c,hash)
	if err!=nil||len(d.Players)!=1{t.Fatalf("detail: %v",err)}
	var out strings.Builder
	if err:=replayTemplate.Execute(&out,struct{Page replayPage;Detail *replayDetail;Category,Next string}{Detail:&d});err!=nil{t.Fatal(err)}
	if strings.Contains(out.String(),"<script>")||!strings.Contains(out.String(),"&lt;script&gt;"){t.Fatal("untrusted name not escaped")}
	if strings.Contains(out.String(),token)||strings.Contains(out.String(),owner){t.Fatal("private configuration leaked")}
}
func TestReplayViewRequiresOwner(t *testing.T){
	r:=httptest.NewRequest(http.MethodGet,"https://example.test/beta/matches",nil)
	w:=httptest.NewRecorder();replayView(w,r)
	if w.Code!=http.StatusSeeOther||w.Header().Get("Location")!="/debug"{t.Fatalf("unauthorized response: %d",w.Code)}
}
func TestReplayConfigurationRejectsUnsafeURL(t *testing.T){
	t.Setenv("REPLAY_OWNER_ID","legacy");t.Setenv("REPLAY_READ_TOKEN",strings.Repeat("a",64))
	for _,v:=range []string{"http://example.test","https://user@example.test","https://example.test/path","https://example.test/?q=1"}{
		t.Setenv("REPLAY_ENGINE_URL",v);if _,err:=configuredReplay();err==nil{t.Fatalf("accepted %s",v)}
	}
	t.Setenv("REPLAY_ENGINE_URL","https://rl-replay-engine-render-test.onrender.com");if _,err:=configuredReplay();err!=nil{t.Fatal(err)}
}

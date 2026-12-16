package main

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"strings"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestTransitionWindow(t *testing.T) {
	t.Setenv("RL_SEASON", "")
	for input, want := range map[string]string{"2026-12-14T07:59:59-08:00": "Season 24", "2026-12-14T16:00:35Z": "Season unknown", "2026-12-14T17:00:00Z": "Season 25", "2027-03-18T06:59:59Z": "Season 25"} {
		at, err := time.Parse(time.RFC3339, input)
		if err != nil || currentSeason(at) != want {
			t.Error(input)
		}
	}
}
func TestStorageAcknowledgment(t *testing.T) {
	t.Setenv("AUTH_BRIDGE_SECRET", "fixture")
	for _, body := range []string{"", "{}", `{"success":false}`, `{"success":true}`} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, body) }))
		t.Setenv("AUTH_BRIDGE_URL", srv.URL)
		err := saveToken("synthetic")
		srv.Close()
		if (err == nil) != (body == `{"success":true}`) {
			t.Error(body)
		}
	}
}

func TestHistoryResponseCompression(t *testing.T) {
 var b strings.Builder
 b.WriteString("{\"history\":[")
 for i:=0;i<1000;i++ {
  if i>0 {b.WriteByte(',')}
  fmt.Fprintf(&b,`{"playlist_id":11,"mmr":%d,"observed_at":%d,"last_confirmed_at":%d,"season":"Season 25","season_source":"recorded","matches_played":%d,"event":"single_match","outcome":"inferred_win"}`, 1400+i%300, 1798761600+i*60,1798761600+i*60,i)
 }
 b.WriteString("]}")
 data:=[]byte(b.String())
 cases:=[]struct{name,encoding string; body []byte; compressed bool}{
  {"gzip","gzip",data,true},
  {"case insensitive","br, GZIP; q=0.8",data,true},
  {"disabled","gzip;q=0, *;q=1",data,false},
  {"unsupported","br",data,false},
  {"invalid quality","gzip;q=invalid",data,false},
  {"small","gzip",[]byte(`{"history":[]}`),false},
 }
 for _,tc:=range cases {
  t.Run(tc.name,func(t *testing.T){
   req:=httptest.NewRequest(http.MethodGet,"/mmr-history",nil)
   req.Header.Set("Accept-Encoding",tc.encoding)
   w:=httptest.NewRecorder()
   writeHistoryResponse(w,req,tc.body)
   if w.Code!=http.StatusOK||w.Header().Get("Cache-Control")!="no-store"||w.Header().Get("Vary")!="Accept-Encoding"{t.Fatal("response metadata changed")}
   if (w.Header().Get("Content-Encoding")=="gzip")!=tc.compressed {t.Fatal("incorrect encoding")}
   result:=w.Body.Bytes()
   if tc.compressed {
    gz,err:=gzip.NewReader(bytes.NewReader(result));if err!=nil{t.Fatal(err)}
    defer gz.Close()
    decoded,err:=io.ReadAll(gz);if err!=nil{t.Fatal(err)}
    t.Logf("History transfer: %d -> %d bytes (%.1f%% reduction)",len(tc.body),len(result),100*(1-float64(len(result))/float64(len(tc.body))))
    if len(result)>=len(tc.body)/2{t.Fatal("expected substantial fixture compression")}
    result=decoded
   }
   if !bytes.Equal(result,tc.body){t.Fatal("history response changed")}
  })
 }
 for i:=0;i<cap(historyCompressionSlots);i++{historyCompressionSlots<-struct{}{}}
 defer func(){for i:=0;i<cap(historyCompressionSlots);i++{<-historyCompressionSlots}}()
 req:=httptest.NewRequest(http.MethodGet,"/mmr-history",nil);req.Header.Set("Accept-Encoding","gzip")
 w:=httptest.NewRecorder();writeHistoryResponse(w,req,data)
 if w.Header().Get("Content-Encoding")!=""||!bytes.Equal(w.Body.Bytes(),data){t.Fatal("busy compression fallback failed")}
}

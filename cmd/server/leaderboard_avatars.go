package main

import (
 "context"
 "encoding/xml"
 "errors"
 "io"
 "net/http"
 "net/url"
 "strconv"
 "strings"
 "sync"
 "time"

 "github.com/dank/rlapi"
)

// Steam avatar enrichment is deliberately independent of the game RPC and
// only runs for visible leaderboard rows. Public Steam IDs are allowlisted
// from the current leaderboard; no arbitrary URLs are ever fetched.
type boardAvatarEntry struct {
 url string
 expires time.Time
 ready chan struct{}
}
var boardAvatarCache=struct{
 sync.Mutex
 entries map[string]*boardAvatarEntry
 nextFetch time.Time
}{entries:make(map[string]*boardAvatarEntry)}
var boardAvatarSlots=make(chan struct{},3)
var boardAvatarClient=&http.Client{
 Timeout:5*time.Second,
 CheckRedirect:func(req *http.Request,via []*http.Request)error{
  if len(via)>=3||req.URL.Scheme!="https"||req.URL.Host!="steamcommunity.com"{return errors.New("unexpected Steam redirect")}
  return nil
 },
}

func boardAvatarAllowed(id string) bool{
 expected:=boardSteamProfileURL(rlapi.NewPlayerID(rlapi.PlatformSteam,id))
 if expected==""{return false}
 if !leaderboardCache.TryLock(){return false}
 defer leaderboardCache.Unlock()
 for _,b:=range leaderboardCache.values{
  for _,g:=range b.Groups{
   for _,p:=range g.Players{if p.SteamProfileURL==expected{return true}}
  }
 }
 return false
}

func safeBoardAvatar(raw string)string{
 u,err:=url.Parse(strings.TrimSpace(raw))
 if err!=nil||u.Scheme!="https"||u.User!=nil||u.Port()!=""||u.RawQuery!=""||u.Fragment!=""{return ""}
 host:=strings.ToLower(u.Hostname())
 if !(strings.HasSuffix(host,".steamstatic.com")||host=="steamcdn-a.akamaihd.net"){return ""}
 return u.String()
}

func fetchBoardAvatar(ctx context.Context,id string) string {
 select{case boardAvatarSlots<-struct{}{}:defer func(){<-boardAvatarSlots}();case <-ctx.Done():return ""}
 boardAvatarCache.Lock()
 now:=time.Now();start:=now
 if boardAvatarCache.nextFetch.After(now){start=boardAvatarCache.nextFetch}
 boardAvatarCache.nextFetch=start.Add(300*time.Millisecond)
 boardAvatarCache.Unlock()
 if delay:=time.Until(start);delay>0{
  t:=time.NewTimer(delay);defer t.Stop()
  select{case <-t.C:case <-ctx.Done():return ""}
 }
 req,err:=http.NewRequestWithContext(ctx,http.MethodGet,"https://steamcommunity.com/profiles/"+id+"/?xml=1",nil)
 if err!=nil{return ""}
 resp,err:=boardAvatarClient.Do(req);if err!=nil{return ""};defer resp.Body.Close()
 if resp.StatusCode!=http.StatusOK{return ""}
 var doc struct{
  ID string `xml:"steamID64"`
  Small string `xml:"avatarMedium"`
  Full string `xml:"avatarFull"`
 }
 if xml.NewDecoder(io.LimitReader(resp.Body,1<<20)).Decode(&doc)!=nil||strings.TrimSpace(doc.ID)!=id{return ""}
 if small:=safeBoardAvatar(doc.Small);small!=""{return small}
 return safeBoardAvatar(doc.Full)
}

func boardAvatarHandler(w http.ResponseWriter,r *http.Request){
 id:=r.URL.Query().Get("id")
 if len(id)!=17{http.NotFound(w,r);return}
 if _,err:=strconv.ParseUint(id,10,64);err!=nil{http.NotFound(w,r);return}
 boardAvatarCache.Lock()
 entry:=boardAvatarCache.entries[id]
 if entry!=nil&&entry.ready==nil&&time.Now().Before(entry.expires){
  avatar:=entry.url;boardAvatarCache.Unlock();sendBoardAvatar(w,r,avatar);return
 }
 if entry!=nil&&entry.ready!=nil{
  ready:=entry.ready;boardAvatarCache.Unlock()
  select{case <-ready:
   boardAvatarCache.Lock();avatar:=entry.url;boardAvatarCache.Unlock();sendBoardAvatar(w,r,avatar)
  case <-r.Context().Done():}
  return
 }
 boardAvatarCache.Unlock()
 if !boardAvatarAllowed(id){w.Header().Set("Cache-Control","no-store");http.Error(w,"Profile not currently available",http.StatusNotFound);return}
 boardAvatarCache.Lock()
 // Another visitor may have queued this ID during the allowlist check.
 if current:=boardAvatarCache.entries[id];current!=nil&&(current.ready!=nil||time.Now().Before(current.expires)){
  ready:=current.ready;boardAvatarCache.Unlock()
  if ready!=nil{select{case <-ready:case <-r.Context().Done():return}}
  boardAvatarCache.Lock();avatar:=current.url;boardAvatarCache.Unlock();sendBoardAvatar(w,r,avatar);return
 }
 if len(boardAvatarCache.entries)>=3000{
  for key,v:=range boardAvatarCache.entries{if v.ready==nil&&time.Now().After(v.expires){delete(boardAvatarCache.entries,key)}}
  if len(boardAvatarCache.entries)>=3000{for key,v:=range boardAvatarCache.entries{if v.ready==nil{delete(boardAvatarCache.entries,key);break}}}
 }
 if len(boardAvatarCache.entries)>=3000{boardAvatarCache.Unlock();http.Error(w,"Avatar cache busy",http.StatusServiceUnavailable);return}
 entry=&boardAvatarEntry{ready:make(chan struct{})};boardAvatarCache.entries[id]=entry
 boardAvatarCache.Unlock()
 // Detached, bounded context lets concurrent visitors share the result.
 ctx,cancel:=context.WithTimeout(context.Background(),10*time.Second)
 avatar:=fetchBoardAvatar(ctx,id);cancel()
 boardAvatarCache.Lock()
 entry.url=avatar;ttl:=6*time.Hour;if avatar==""{ttl=3*time.Minute}
 entry.expires=time.Now().Add(ttl);close(entry.ready);entry.ready=nil
 boardAvatarCache.Unlock()
 sendBoardAvatar(w,r,avatar)
}

func sendBoardAvatar(w http.ResponseWriter,r *http.Request,avatar string){
 if avatar==""{w.Header().Set("Cache-Control","public, max-age=120");http.NotFound(w,r);return}
 w.Header().Set("Cache-Control","public, max-age=1800")
 http.Redirect(w,r,avatar,http.StatusFound)
}

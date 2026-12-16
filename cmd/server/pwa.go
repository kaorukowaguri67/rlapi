package main

import (
 "crypto/sha256"
 "encoding/json"
 "fmt"
 "net/http"
 "strings"
)

var pwaThemeColors=map[string]string{"bw":"#050505","kaoruko":"#24151e","naruto":"#030303","purple":"#0d0913"}
var pwaThemes=[]string{"bw","kaoruko","naruto","purple"}

func pwaTheme(value string) string {
 if _,ok:=pwaThemeColors[value];ok{return value}
 return "bw"
}

// Server-render the selected icon metadata, rather than relying only on a
// dynamically replaced link (some mobile browsers snapshot it at install).
func pwaPageHead(page,selected string) string {
 theme:=pwaTheme(selected)
 if selected==""{return page}
 page=strings.Replace(page,`href="/manifest.webmanifest"`,`href="/manifest.webmanifest?icon=`+theme+`"`,1)
 page=strings.Replace(page,`href="/pwa-icon-180.png"`,`href="/pwa-icons/`+theme+`-180.png"`,1)
 return page
}

func pwaManifest(source []byte,selected string) []byte {
 theme:=pwaTheme(selected)
 var m map[string]any
 if err:=json.Unmarshal(source,&m);err!=nil{panic(err)}
 m["background_color"]=pwaThemeColors[theme]
 m["theme_color"]=pwaThemeColors[theme]
 // All variants share one stable app identity. The launch URL carries the
 // installation choice across browsers which isolate PWA storage.
 if selected!=""{m["start_url"]="/?icon="+theme}
 m["icons"]=[]map[string]string{
  {"src":"/pwa-icons/"+theme+"-192.png","sizes":"192x192","type":"image/png","purpose":"any"},
  {"src":"/pwa-icons/"+theme+"-512.png","sizes":"512x512","type":"image/png","purpose":"any"},
 }
 data,err:=json.Marshal(m);if err!=nil{panic(err)}
 return data
}

func registerPWA(mux *http.ServeMux, versionedHTML string) {
 read:=func(name string)[]byte{data,err:=dashboardFiles.ReadFile("web/"+name);if err!=nil{panic(err)};return data}
 worker:=read("sw.js")
 offline:=read("pwa-offline.html")
 manifest:=read("manifest.webmanifest")
 hash:=sha256.New()
 for _,part:=range [][]byte{[]byte(versionedHTML),worker,offline,manifest}{_,_=hash.Write(part)}
 serve:=func(path,kind,cache string,data []byte){
  mux.HandleFunc("GET "+path,func(w http.ResponseWriter,r *http.Request){
   w.Header().Set("Content-Type",kind);w.Header().Set("Cache-Control",cache)
   w.Header().Set("X-Content-Type-Options","nosniff")
   _,_=w.Write(data)
  })
 }
 for _,theme:=range pwaThemes{
  for _,size:=range []int{180,192,512}{
   filename:=fmt.Sprintf("pwa-icons/%s-%d.png",theme,size)
   data:=read(filename)
   _,_=hash.Write(data)
   serve("/"+filename,"image/png","public, max-age=3600",data)
   // Keep old installed PWAs and legacy HTML routes working.
   if theme=="bw"{serve(fmt.Sprintf("/pwa-icon-%d.png",size),"image/png","public, max-age=3600",data)}
  }
 }
 revision:=fmt.Sprintf("%x",hash.Sum(nil)[:12])
 worker=[]byte(strings.ReplaceAll(string(worker),"__RL_PWA_VERSION__",revision))
 variants:=map[string][]byte{"":pwaManifest(manifest,"")}
 for _,theme:=range pwaThemes{variants[theme]=pwaManifest(manifest,theme)}
 mux.HandleFunc("GET /manifest.webmanifest",func(w http.ResponseWriter,r *http.Request){
  selected:=r.URL.Query().Get("icon")
  data,ok:=variants[selected];if !ok{data=variants["bw"]}
  w.Header().Set("Content-Type","application/manifest+json; charset=utf-8")
  w.Header().Set("Cache-Control","no-cache")
  w.Header().Set("X-Content-Type-Options","nosniff")
  _,_=w.Write(data)
 })
 serve("/sw.js","text/javascript; charset=utf-8","no-cache",worker)
 serve("/pwa-offline","text/html; charset=utf-8","no-cache",offline)
}

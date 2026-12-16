package main

import (
 "bytes"
 "crypto/sha256"
 "fmt"
 "image"
 "image/color"
 "image/png"
 "net/http"
 "strings"
)

// The icon is generated locally from a simple RL Stats shield monogram. No
// external requests or new Go modules are needed. The center fits maskable icons.
func pwaIcon(size int) []byte {
 img:=image.NewRGBA(image.Rect(0,0,size,size))
 bg:=color.RGBA{24,21,30,255}
 edge:=color.RGBA{234,224,245,255}
 white:=color.RGBA{255,255,255,255}
 blue:=color.RGBA{35,104,177,255}
 deep:=color.RGBA{20,59,112,255}
 type point struct{x,y float64}
 shield:=[]point{{.22,.24},{.50,.17},{.78,.24},{.74,.57},{.64,.70},{.50,.80},{.36,.70},{.26,.57}}
 inside:=func(x,y float64,p []point)bool{
  hit:=false
  for i,j:=0,len(p)-1;i<len(p);j,i=i,i+1 {
   a,b:=p[i],p[j]
   if (a.y>y)!=(b.y>y)&&x<(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x{hit=!hit}
  }
  return hit
 }
 inner:=make([]point,len(shield));for i,p:=range shield{inner[i]=point{.5+(p.x-.5)*.92,.5+(p.y-.5)*.92}}
 // A compact, legible geometric RL monogram inside the shield.
 rect:=func(x,y,x0,y0,x1,y1 float64)bool{return x>=x0&&x<=x1&&y>=y0&&y<=y1}
 for y:=0;y<size;y++{for x:=0;x<size;x++{
  xx,yy:=(float64(x)+.5)/float64(size),(float64(y)+.5)/float64(size)
  c:=bg
  if inside(xx,yy,shield){c=edge}
  if inside(xx,yy,inner){
   c=blue;if yy>.50+.17*(xx-.5){c=deep}
   if rect(xx,yy,.34,.36,.38,.60)||rect(xx,yy,.38,.36,.48,.40)||rect(xx,yy,.45,.40,.49,.48)||rect(xx,yy,.38,.47,.48,.51)|| (yy>=.50&&yy<=.60&&xx>=.40+(yy-.50)*.65&&xx<=.445+(yy-.50)*.65) ||rect(xx,yy,.54,.36,.58,.60)||rect(xx,yy,.58,.56,.67,.60){c=white}
  }
  img.SetRGBA(x,y,c)
 }}
 var out bytes.Buffer
 if err:=png.Encode(&out,img);err!=nil{panic(err)}
 return out.Bytes()
}

func registerPWA(mux *http.ServeMux, versionedHTML string) {
 read:=func(name string)[]byte{data,err:=dashboardFiles.ReadFile("web/"+name);if err!=nil{panic(err)};return data}
 worker:=read("sw.js")
 offline:=read("pwa-offline.html")
 manifest:=read("manifest.webmanifest")
 hash:=sha256.New()
 for _,part:=range [][]byte{[]byte(versionedHTML),worker,offline,manifest}{_,_=hash.Write(part)}
 revision:=fmt.Sprintf("%x",hash.Sum(nil)[:12])
 worker=[]byte(strings.ReplaceAll(string(worker),"__RL_PWA_VERSION__",revision))
 serve:=func(path,kind,cache string,data []byte){
  mux.HandleFunc("GET "+path,func(w http.ResponseWriter,r *http.Request){
   w.Header().Set("Content-Type",kind);w.Header().Set("Cache-Control",cache)
   w.Header().Set("X-Content-Type-Options","nosniff")
   _,_=w.Write(data)
  })
 }
 serve("/manifest.webmanifest","application/manifest+json; charset=utf-8","no-cache",manifest)
 serve("/sw.js","text/javascript; charset=utf-8","no-cache",worker)
 serve("/pwa-offline","text/html; charset=utf-8","no-cache",offline)
 for _,size:=range []int{180,192,512}{serve(fmt.Sprintf("/pwa-icon-%d.png",size),"image/png","public, max-age=3600",pwaIcon(size))}
}

package main

import (
 "bytes"
 "image"
 "image/color"
 "image/png"
 "net/http"
 "os"
 "path/filepath"
 "regexp"
 "sync"
 "time"
)

// Small, opt-in variants for static badges. Originals remain available to
// all existing callers, including the larger cinematic rank animations.
var badgeVariantName = regexp.MustCompile(`^(?:Unranked|unranked|[BSPGDC][123]|GC[123]|SSL)\.png$`)
var badgeVariants = struct {
 sync.Mutex
 files map[string][]byte
}{files: make(map[string][]byte)}

// Area averaging uses premultiplied alpha to avoid dark fringes.
func resizeBadge(src image.Image, limit int) image.Image {
 b := src.Bounds()
 w,h := b.Dx(),b.Dy()
 if w<=limit && h<=limit { return src }
 dw,dh := limit,limit
 if w>h { dh=max(1,h*limit/w) } else { dw=max(1,w*limit/h) }
 dst:=image.NewRGBA(image.Rect(0,0,dw,dh))
 for y:=0;y<dh;y++ {
  y0,y1:=y*h/dh,(y+1)*h/dh
  for x:=0;x<dw;x++ {
   x0,x1:=x*w/dw,(x+1)*w/dw
   var r,g,bl,a,n uint64
   for sy:=y0;sy<y1;sy++ {
    for sx:=x0;sx<x1;sx++ {
     rr,gg,bb,aa:=src.At(b.Min.X+sx,b.Min.Y+sy).RGBA()
     r+=uint64(rr);g+=uint64(gg);bl+=uint64(bb);a+=uint64(aa);n++
    }
   }
   dst.SetRGBA(x,y,color.RGBA{R:uint8(r/n>>8),G:uint8(g/n>>8),B:uint8(bl/n>>8),A:uint8(a/n>>8)})
  }
 }
 return dst
}

func serveSmallBadge(w http.ResponseWriter,r *http.Request) bool {
 if r.URL.Query().Get("size")!="128" { return false }
 name:=filepath.Base(r.URL.Path)
 if r.URL.Path!="/badges/"+name || !badgeVariantName.MatchString(name) { return false }
 badgeVariants.Lock()
 data,known:=badgeVariants.files[name]
 if !known {
  // Only trusted, repository-owned PNGs are decoded; requests cannot supply images.
  f,err:=os.Open(filepath.Join("badge",name))
  if err==nil {
   img,decodeErr:=png.Decode(f);f.Close()
   if decodeErr==nil {
    var buf bytes.Buffer
    if png.Encode(&buf,resizeBadge(img,128))==nil {
     if info,statErr:=os.Stat(filepath.Join("badge",name));statErr==nil&&int64(buf.Len())<info.Size() {
      data=buf.Bytes()
     }
    }
   }
  }
  badgeVariants.files[name]=data // Cache failed or non-beneficial conversions too.
 }
 badgeVariants.Unlock()
 if data==nil { return false }
 w.Header().Set("Content-Type","image/png")
 w.Header().Set("Cache-Control","public, max-age=86400")
 http.ServeContent(w,r,name,time.Time{},bytes.NewReader(data))
 return true
}

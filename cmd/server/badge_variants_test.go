package main

import (
 "image"
 "image/color"
 "testing"
 "os"
 "path/filepath"
 "image/png"
 "bytes"
)

func TestResizeBadgePreservesAspectAndAlpha(t *testing.T) {
 src:=image.NewNRGBA(image.Rect(0,0,256,128))
 for y:=0;y<128;y++ { for x:=0;x<128;x++ { src.SetNRGBA(x,y,color.NRGBA{R:255,A:128}) } }
 dst:=resizeBadge(src,128)
 if dst.Bounds().Dx()!=128||dst.Bounds().Dy()!=64 { t.Fatalf("unexpected bounds: %v",dst.Bounds()) }
 r,g,b,a:=dst.At(10,10).RGBA()
 if a<32000||a>33500||r!=a||g!=0||b!=0 { t.Fatalf("unexpected premultiplied pixel: %d %d %d %d",r,g,b,a) }
 _,_,_,a=dst.At(100,10).RGBA()
 if a!=0 { t.Fatalf("transparent pixel became opaque: %d",a) }
}

func TestResizeBadgeNeverUpscales(t *testing.T) {
 src:=image.NewRGBA(image.Rect(0,0,32,64))
 if resizeBadge(src,128)!=src { t.Fatal("small original should be reused") }
}

func TestBadgeVariantNames(t *testing.T) {
 for _,name:=range []string{"unranked.png","GC3.png","SSL.png","D2.png"} {
  if !badgeVariantName.MatchString(name) { t.Errorf("valid name rejected: %s",name) }
 }
 for _,name:=range []string{"../D2.png","D4.png","other.png","SSL.jpg"} {
  if badgeVariantName.MatchString(name) { t.Errorf("unexpected name accepted: %s",name) }
 }
}

func TestRepositoryBadgeSavings(t *testing.T) {
 paths,err:=filepath.Glob("../../badge/*.png")
 if err!=nil||len(paths)!=23 { t.Fatalf("expected 23 repository badges, got %d (%v)",len(paths),err) }
 var original,optimized int64
 for _,path:=range paths {
  f,err:=os.Open(path);if err!=nil {t.Fatal(err)}
  img,err:=png.Decode(f);f.Close();if err!=nil {t.Fatal(err)}
  info,err:=os.Stat(path);if err!=nil {t.Fatal(err)}
  var buf bytes.Buffer
  dst:=resizeBadge(img,128)
  if dst.Bounds().Dx()>128||dst.Bounds().Dy()>128 {t.Fatal("oversized variant")}
  if err:=png.Encode(&buf,dst);err!=nil {t.Fatal(err)}
  size:=min(info.Size(),int64(buf.Len()))
  original+=info.Size();optimized+=size
  t.Logf("%s: %d -> %d bytes",filepath.Base(path),info.Size(),size)
 }
 t.Logf("Total: %d -> %d bytes (%.1f%% reduction)",original,optimized,100*(1-float64(optimized)/float64(original)))
 if optimized>=original {t.Fatal("expected savings across repository badges")}
}

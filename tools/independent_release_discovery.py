"""Independent release evidence; never guess or publish authentication values."""
import json
import re
import sys
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.parse import urlparse
from urllib.request import Request, build_opener
from upstream_version import NoRedirect, ORIGIN, config, json_get
from pathlib import Path

NEWS = "https://www.rocketleague.com/news"
STEAM = "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=252950&count=30&maxlength=2000&feeds=steam_community_announcements"
ARTICLE = re.compile(r"/news/rocket-league(?:-s[0-9]{1,3})?-patch-notes-v[0-9]{2,5}/?", re.I)
PATCH = re.compile(r"\bRocket League(?:\s+S[0-9]{1,3})?\s+Patch Notes\s+v?([0-9]{1,3}\.[0-9]{1,3})\b", re.I)
LABEL = re.compile(r"\bVersion\s*:\s*Rocket League\s+v?([0-9]{1,3}\.[0-9]{1,3})\b", re.I)
BUILD = re.compile(r"\b(?:Rocket League|game|client|PsyNet)\s+build(?:\s+ID)?\s*[:=]\s*([0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10})\b", re.I)

def public_get(url, limit=8*1024*1024):
    parts=urlparse(url)
    if url not in (NEWS, STEAM) and not (parts.scheme=="https" and parts.netloc=="www.rocketleague.com"
                                        and ARTICLE.fullmatch(parts.path) and not parts.query and not parts.fragment):
        raise ValueError("unapproved source")
    request = Request(url, headers={"User-Agent":"rlapi-release-observer/1.0", "Accept":"application/json" if url==STEAM else "text/html"})
    with build_opener(NoRedirect()).open(request, timeout=20) as response:
        data = response.read(limit+1)
        if response.status != 200 or len(data)>limit:
            raise ValueError("invalid response")
        return data.decode("utf-8")

class Page(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links, self.text = [], []
        self.hidden = 0
    def handle_starttag(self, tag, attrs):
        if tag in ("script","style","template"):
            self.hidden += 1
        if tag=="a":
            href=dict(attrs).get("href","")
            if isinstance(href,str):
                self.links.append(href)
    def handle_endtag(self, tag):
        if tag in ("script","style","template"):
            self.hidden=max(0,self.hidden-1)
    def handle_data(self, data):
        if not self.hidden:
            self.text.append(data)

def article_urls(raw):
    page=Page()
    page.feed(raw)
    urls=[]
    for href in page.links:
        if href.startswith("https://www.rocketleague.com/"):
            href=href.removeprefix("https://www.rocketleague.com")
        if ARTICLE.fullmatch(href):
            url="https://www.rocketleague.com"+href.rstrip("/")
            if url not in urls:
                urls.append(url)
    return urls[:6]

def version_key(version):
    return tuple(map(int,version.split(".")))

def explicit_build(text):
    values=set()
    for build in BUILD.findall(text):
        try:
            datetime.strptime(build.split(".")[0],"%y%m%d")
            values.add(build)
        except ValueError:
            pass
    return next(iter(values)) if len(values)==1 else None

def parse_article(raw, url):
    page=Page()
    page.feed(raw)
    plain=" ".join(page.text)
    versions=set(LABEL.findall(plain))
    if len(versions)!=1:
        # A visible patch title can identify version, but not an internal build.
        versions=set(PATCH.findall(plain))
    if len(versions)!=1:
        return None
    version=next(iter(versions))
    return {"version":version,"game_build":explicit_build(plain),"source":url}

def official_releases(fetch=public_get):
    observations=[]
    for url in article_urls(fetch(NEWS)):
        try:
            row=parse_article(fetch(url),url)
            if row:
                observations.append(row)
        except Exception:
            continue
    if not observations:
        raise ValueError("official patch evidence absent")
    return sorted(observations,key=lambda p:version_key(p["version"]),reverse=True)

def steam_releases(raw):
    data=json.loads(raw)
    if data["appnews"]["appid"]!=252950:
        raise ValueError("unexpected app")
    out=[]
    for item in data["appnews"]["newsitems"]:
        if item.get("feedname")!="steam_community_announcements":
            continue
        match=PATCH.fullmatch(str(item.get("title","")).strip())
        if match:
            out.append({"version":match[1],"game_build":None,"source":"Steam official community announcement"})
    if not out:
        raise ValueError("Steam patch evidence absent")
    return sorted(out,key=lambda p:version_key(p["version"]),reverse=True)

def discover(fetch=public_get, health_fetch=json_get, sdk_path=Path("psynet.go")):
    sources={}
    failures=[]
    try:
        sources["official_site"]=official_releases(fetch)[0]
    except Exception:
        failures.append("official_site")
    try:
        sources["steam"]=steam_releases(fetch(STEAM))[0]
    except Exception:
        failures.append("steam")
    if not sources:
        raise ValueError("no release source verified")
    latest=max(sources.values(),key=lambda p:version_key(p["version"]))["version"]
    versions={v["version"] for v in sources.values()}
    # Only an explicitly labeled build on the latest official article is evidence.
    official=sources.get("official_site",{})
    observed=official.get("game_build") if official.get("version")==latest else None
    deployed=None
    authenticated=None
    try:
        health=health_fetch(ORIGIN+"/health")
        value=health.get("game_build")
        if isinstance(value,str) and re.fullmatch(r"[0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10}",value):
            deployed=value
        authenticated=health.get("authenticated") is True
    except Exception:
        pass
    local=config(sdk_path.read_text(encoding="utf-8"))[0]
    return {"latest_public_patch":latest,"sources":sources,"unavailable_sources":failures,
            "sources_agree":len(sources)>1 and len(versions)==1,"explicit_official_game_build":observed,
            "deployed_game_build":deployed,"repository_game_build":local,"authenticated":authenticated,
            "build_matches_official_evidence":(deployed==observed if observed and deployed else None),
            "promotion":"report_only","compatibility_metadata_complete":False,
            "note":"A public patch number is not an internal build ID. Feature set and build secret are not inferred."}

if __name__=="__main__":
    try:
        result=discover()
        report=json.dumps(result,indent=2,sort_keys=True)
        print(report)
        import os
        if "GITHUB_STEP_SUMMARY" in os.environ:
            with open(os.environ["GITHUB_STEP_SUMMARY"],"a",encoding="utf-8") as f:
                f.write("## Independent release evidence\n\n```json\n"+report+"\n```\n")
    except Exception as exc:
        print("Release discovery unverified:",type(exc).__name__,file=sys.stderr)
        sys.exit(1)

"""Use only stable releases of the original SDK. Never execute upstream code
or print source configuration values other than the public game version."""
import argparse
import json
import math
import os
import pathlib
import re
import sys
import time
from datetime import datetime, timezone
from urllib.request import Request, build_opener, HTTPRedirectHandler

API = "https://api.github.com/repos/dank/rlapi"
RAW = "https://raw.githubusercontent.com/dank/rlapi/"
ORIGIN = "https://rocket-league-api.onrender.com"
FIELDS = ("gameVersion", "featureSet", "buildSecret")
PATTERNS = (
    r"[0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10}",
    r"PrimeUpdate[0-9]{1,6}_[A-Za-z0-9]{1,128}",
    r"[A-Za-z0-9_+/=.-]{16,256}",
)
SHA = r"[0-9a-f]{40}"
TAG = r"v[0-9]+\.[0-9]+\.[0-9]+"

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def get(url, limit=262144):
    req = Request(url, headers={"Accept": "application/json",
                                 "User-Agent": "rlapi-version-monitor/1.0",
                                 "Cache-Control": "no-cache"})
    with build_opener(NoRedirect()).open(req, timeout=20) as res:
        data = res.read(limit + 1)
        if res.status != 200 or len(data) > limit:
            raise ValueError("invalid response")
        return data

def json_get(url):
    return json.loads(get(url))

def field_pattern(name):
    return re.compile(r'(?m)^([ \t]*' + name + r'[ \t]*=[ \t]*)"([^"\r\n]+)"([ \t]*)$')

def config(source):
    values = []
    for name, pattern in zip(FIELDS, PATTERNS):
        matches = list(field_pattern(name).finditer(source))
        if len(matches) != 1 or not re.fullmatch(pattern, matches[0][2]):
            raise ValueError("invalid SDK configuration field: " + name)
        values.append(matches[0][2])
    datetime.strptime(values[0].split(".")[0], "%y%m%d")
    return tuple(values)

def build_order(value):
    return tuple(map(int, value.split(".")))

def plan(local, upstream):
    old, new = config(local), config(upstream)
    if old == new:
        return local, False
    if build_order(new[0]) <= build_order(old[0]):
        raise ValueError("non-newer or conflicting upstream configuration")
    if int(new[1].split("_")[0][11:]) < int(old[1].split("_")[0][11:]):
        raise ValueError("upstream feature generation regressed")
    updated = local
    for name, value in zip(FIELDS, new):
        updated, count = field_pattern(name).subn(
            lambda match: match[1] + '"' + value + '"' + match[3], updated)
        if count != 1:
            raise ValueError("unexpected replacement count")
    if config(updated) != new:
        raise ValueError("configuration validation failed")
    return updated, True

def latest_commit():
    release = json_get(API + "/releases/latest")
    tag = release.get("tag_name", "")
    if release.get("draft") is not False or release.get("prerelease") is not False or not re.fullmatch(TAG, tag):
        raise ValueError("no eligible stable release")
    commit = json_get(API + "/commits/" + tag).get("sha", "")
    if not re.fullmatch(SHA, commit):
        raise ValueError("invalid release commit")
    return commit

def candidate(commit, path, apply):
    if not re.fullmatch(SHA, commit):
        raise ValueError("invalid pinned commit")
    upstream = get(RAW + commit + "/psynet.go").decode("utf-8")
    local = path.read_text(encoding="utf-8")
    updated, changed = plan(local, upstream)
    version = config(updated)[0]
    if apply and changed:
        path.write_text(updated, encoding="utf-8")
    return changed, version

def fresh(health, skills, build=None, now=None):
    if health.get("online") is not True or health.get("authenticated") is not True:
        return False
    if build is not None and health.get("game_build") != build:
        return False
    if skills.get("StatsStale") is not False:
        return False
    try:
        stamp = datetime.fromisoformat(skills["StatsFetchedAt"].replace("Z", "+00:00"))
        age = ((now or datetime.now(timezone.utc)) - stamp).total_seconds()
        if not -5 <= age <= 120:
            return False
        for playlist in (10, 11, 13):
            matches = [r for r in skills["Skills"] if r.get("Playlist") == playlist]
            if len(matches) != 1:
                return False
            mmr = matches[0]["MMR"]
            if type(mmr) not in (int, float) or not math.isfinite(mmr):
                return False
            if not 0 <= round(mmr * 20 + 100) <= 10000:
                return False
        return True
    except (ValueError, TypeError, KeyError, AttributeError, OverflowError):
        return False

def verify(build, attempts=8):
    for index in range(attempts):
        try:
            health = json_get(ORIGIN + "/health")
            skills = json_get(ORIGIN + "/get-skills")
            if fresh(health, skills, build):
                print("Live build and fresh competitive stats verified:", build)
                return
        except Exception:
            pass
        if index + 1 < attempts:
            time.sleep(20)
    raise ValueError("live build and fresh stats not verified")

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--commit")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--verify")
    parser.add_argument("--verify-attempts", type=int, default=8, choices=range(1,9))
    parser.add_argument("--path", type=pathlib.Path, default=pathlib.Path("psynet.go"))
    args = parser.parse_args()
    if args.verify:
        if not re.fullmatch(PATTERNS[0], args.verify):
            raise ValueError("invalid expected build")
        verify(args.verify, attempts=args.verify_attempts)
        return
    commit = args.commit or latest_commit()
    changed, version = candidate(commit, args.path, args.apply)
    print("Stable release check:", version, "update required" if changed else "up to date")
    if "GITHUB_OUTPUT" in os.environ:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
            out.write(f"changed={str(changed).lower()}\ncommit={commit}\nversion={version}\n")

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Never emit network response bodies, arbitrary source, or credentials.
        print("Version check or live verification failed:", type(error).__name__, file=sys.stderr)
        sys.exit(1)

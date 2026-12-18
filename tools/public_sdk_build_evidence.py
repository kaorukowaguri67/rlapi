"""Read-only third-party SDK header evidence for explicit Psyonix build IDs."""
import json
import re
import sys
from datetime import datetime, timezone
from urllib.request import Request, urlopen
from upstream_version import ORIGIN, json_get

URL = "https://raw.githubusercontent.com/smallest-cock/RLSDK/main/RLSDK/SdkHeaders.hpp"
BUILD = re.compile(r"(?im)^\s*#\s*Psyonix Build ID:\s*([0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10})\s*$")
MAX_AGE_DAYS = 45

def parse(text, today=None):
    found = set(BUILD.findall(text))
    if len(found) != 1:
        raise ValueError("SDK header has missing or conflicting Psyonix build IDs")
    build = found.pop()
    date = datetime.strptime(build[:6], "%y%m%d").date()
    today = today or datetime.now(timezone.utc).date()
    age = (today - date).days
    if age < 0:
        raise ValueError("SDK header build date is future-dated")
    return {"psynet_build_id": build, "build_date": date.isoformat(),
            "age_days": age, "recent_build_date": age <= MAX_AGE_DAYS, "current_build_verified": False, "source": URL, "source_kind": "third_party_generated_sdk",
            "feature_set": None, "compatibility_secret": None, "promotion": "report_only",
            "note": "Recent build date does not prove latest build or compatibility."}

def compare_deployed(evidence, health):
    deployed = health.get('game_build')
    authenticated = health.get('authenticated') is True
    if not isinstance(deployed, str) or not re.fullmatch(r'[0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10}', deployed):
        deployed = None
    evidence['deployed_psynet_build_id'] = deployed
    evidence['deployed_authenticated'] = authenticated
    evidence['matches_deployed_build'] = (evidence['psynet_build_id'] == deployed) if deployed else None
    evidence['older_than_deployed_build'] = (tuple(map(int, evidence['psynet_build_id'].split('.'))) < tuple(map(int, deployed.split('.')))) if deployed else None
    evidence['current_build_verified'] = bool(authenticated and deployed and evidence['psynet_build_id'] == deployed)
    return evidence

def main():
    req = Request(URL, headers={"User-Agent": "rlapi-sdk-build-observer/1.0"})
    with urlopen(req, timeout=15) as response:
        if response.status != 200:
            raise ValueError("SDK source HTTP error")
        raw = response.read(1_000_001)
        if len(raw) > 1_000_000:
            raise ValueError("SDK header too large")
    evidence = parse(raw.decode("utf-8"))
    try:
        compare_deployed(evidence, json_get(ORIGIN + "/health"))
    except Exception:
        evidence["deployed_check_unavailable"] = True
    print(json.dumps(evidence, indent=2))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Independent SDK build evidence unavailable:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

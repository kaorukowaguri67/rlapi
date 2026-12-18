"""Read-only third-party SDK header evidence for explicit Psyonix build IDs."""
import json
import re
import sys
from datetime import datetime
from urllib.request import Request, urlopen

URL = "https://raw.githubusercontent.com/smallest-cock/RLSDK/main/RLSDK/SdkHeaders.hpp"
BUILD = re.compile(r"(?im)^\s*#\s*Psyonix Build ID:\s*([0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10})\s*$")
MAX_AGE_DAYS = 45

def parse(text, today=None):
    found = set(BUILD.findall(text))
    if len(found) != 1:
        raise ValueError("SDK header has missing or conflicting Psyonix build IDs")
    build = found.pop()
    date = datetime.strptime(build[:6], "%y%m%d").date()
    today = today or datetime.utcnow().date()
    age = (today - date).days
    if age < 0 or age > MAX_AGE_DAYS:
        raise ValueError("SDK header build date is future-dated or stale")
    return {"psynet_build_id": build, "build_date": date.isoformat(),
            "age_days": age, "source": URL, "source_kind": "third_party_generated_sdk",
            "feature_set": None, "compatibility_secret": None, "promotion": "report_only",
            "note": "Header evidence is independent of dank/rlapi but not guaranteed current."}

def main():
    req = Request(URL, headers={"User-Agent": "rlapi-sdk-build-observer/1.0"})
    with urlopen(req, timeout=15) as response:
        if response.status != 200:
            raise ValueError("SDK source HTTP error")
        raw = response.read(1_000_001)
        if len(raw) > 1_000_000:
            raise ValueError("SDK header too large")
    print(json.dumps(parse(raw.decode("utf-8")), indent=2))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Independent SDK build evidence unavailable:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

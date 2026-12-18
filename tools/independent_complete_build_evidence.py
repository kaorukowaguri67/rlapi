"""Report-only independent complete PsyNet build evidence. Never print or deploy secrets."""
import hashlib
import json
import re
import sys
from urllib.request import Request, urlopen

SOURCE = "https://raw.githubusercontent.com/CustomRL/rl-sdk-history/main/build.txt"
VERSION = re.compile(r"^\d{6}\.\d{1,10}\.\d{1,10}$")
FEATURE = re.compile(r"^[A-Za-z0-9_.]{1,64}$")
SECRET = re.compile(r"^[A-Za-z0-9+/=_-]{16,256}$")

def parse(source):
    candidates = []
    for line in source.lstrip("\ufeff").splitlines():
        fields = line.split("\t")
        if len(fields) < 4:
            continue
        record = dict(field.split("=", 1) for field in fields[1:] if "=" in field)
        version = record.get("gameVersion", "")
        feature = record.get("featureSet", "")
        secret = record.get("buildSecret", "")
        if not (VERSION.fullmatch(version) and FEATURE.fullmatch(feature) and SECRET.fullmatch(secret)):
            continue
        if record.get("build_id") != version:
            continue
        candidates.append((tuple(map(int, version.split("."))), fields[0], version, feature, secret, record.get("steam", "")))
    if not candidates:
        raise ValueError("No complete valid build records")
    latest = max(item[0] for item in candidates)
    matches = [item for item in candidates if item[0] == latest]
    if len({(item[3], item[4]) for item in matches}) != 1:
        raise ValueError("Conflicting latest build compatibility records")
    _, observed, version, feature, secret, steam = max(matches, key=lambda item: item[1])
    return {"source": SOURCE, "observed_at": observed, "game_version": version,
            "feature_set": feature, "build_secret_present": True,
            "build_secret_sha256_prefix": hashlib.sha256(secret.encode()).hexdigest()[:12],
            "steam_build_id": steam, "promotion": "report_only",
            "validated_with_psynet": False,
            "note": "Independent complete metadata exists; live authentication compatibility unverified."}

def main():
    req = Request(SOURCE, headers={"User-Agent": "rlapi-independent-build-observer/1.0"})
    with urlopen(req, timeout=15) as response:
        if response.status != 200:
            raise ValueError("Source HTTP error")
        data = response.read(200_001)
    if len(data) > 200_000:
        raise ValueError("Source too large")
    print(json.dumps(parse(data.decode("utf-8-sig")), indent=2))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Independent complete build evidence unavailable:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

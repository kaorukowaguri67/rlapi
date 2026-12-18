"""Offline, source-independent compatibility extraction from authorized artifacts.

Only explicitly labelled triples are accepted; no guesses from nearby strings.
Never logs or persists extracted build secrets. Does not authenticate or deploy.
"""
import argparse
import hashlib
import json
import pathlib
import re
import sys

MAX_BYTES = 32 * 1024 * 1024
VERSION = rb"[0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10}"
FEATURE = rb"[A-Za-z0-9_.]{1,128}"
SECRET = rb"[A-Za-z0-9_+/=.-]{16,256}"
FIELDS = {
    "gameVersion": re.compile(rb'(?<![A-Za-z0-9_])(?:gameVersion|GameVersion)\s*[:=]\s*["\x27]?('+VERSION+rb')', re.I),
    "featureSet": re.compile(rb'(?<![A-Za-z0-9_])(?:featureSet|FeatureSet)\s*[:=]\s*["\x27]?('+FEATURE+rb')', re.I),
    "buildSecret": re.compile(rb'(?<![A-Za-z0-9_])(?:buildSecret|BuildSecret)\s*[:=]\s*["\x27]?('+SECRET+rb')', re.I),
}
WINDOW = 8192

def strings_from_binary(blob):
    # Preserve boundaries between unrelated strings; support ASCII and UTF-16LE.
    ascii_runs = re.findall(rb'[\x20-\x7e\r\n\t]{16,}', blob)
    wide_runs = re.findall(rb'(?:[\x09\x0a\x0d\x20-\x7e]\x00){16,}', blob)
    return [x for x in ascii_runs] + [x[::2] for x in wide_runs]

def extract(blob):
    if len(blob) > MAX_BYTES:
        raise ValueError("artifact too large")
    records = set()
    for segment in strings_from_binary(blob):
        found = {name: [(m.start(), m.group(1).decode("ascii")) for m in pattern.finditer(segment)]
                 for name, pattern in FIELDS.items()}
        for pos, version in found["gameVersion"]:
            nearby = {}
            for name in ("featureSet", "buildSecret"):
                values = {value for at, value in found[name] if abs(at-pos) <= WINDOW}
                if len(values) != 1:
                    break
                nearby[name] = values.pop()
            if len(nearby) == 2:
                records.add((version, nearby["featureSet"], nearby["buildSecret"]))
    if len(records) != 1:
        raise ValueError("no unique complete labelled compatibility triple")
    version, feature, secret = records.pop()
    return {"game_version": version, "feature_set": feature,
            "build_secret_present": True,
            "build_secret_sha256_prefix": hashlib.sha256(secret.encode()).hexdigest()[:12],
            "validated_with_psynet": False, "promotion": "blocked_pending_isolated_verification",
            "extraction_method": "offline_authorized_artifact"}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("artifact", type=pathlib.Path, help="Authorized local file, never downloaded by this tool")
    args = parser.parse_args()
    if args.artifact.stat().st_size > MAX_BYTES:
        raise ValueError("artifact too large")
    print(json.dumps(extract(args.artifact.read_bytes()), indent=2))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Offline compatibility extraction failed:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

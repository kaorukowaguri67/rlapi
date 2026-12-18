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
# Values must be in the same contiguous record, not merely nearby in a binary.
# A blank line is a hard record boundary; a record with duplicate fields fails.
MAX_RECORD_BYTES = 2048

def strings_from_binary(blob):
    ascii_runs = re.findall(rb'[\x20-\x7e\r\n\t]{16,}', blob)
    wide_runs = re.findall(rb'(?:[\x09\x0a\x0d\x20-\x7e]\x00){16,}', blob)
    return [x for x in ascii_runs] + [x[::2] for x in wide_runs]

def collect_candidates(blob):
    if len(blob) > MAX_BYTES:
        raise ValueError("artifact too large")
    records = set()
    ambiguous = False
    for segment in strings_from_binary(blob):
        for record in re.split(rb'(?:\r?\n)[ \t]*(?:\r?\n)+', segment):
            if len(record) > MAX_RECORD_BYTES:
                continue
            found = {name: [m.group(1).decode("ascii") for m in pattern.finditer(record)]
                     for name, pattern in FIELDS.items()}
            if not any(found.values()):
                continue
            if any(len(values) > 1 for values in found.values()):
                ambiguous = True
                continue
            if all(len(values) == 1 for values in found.values()):
                records.add(tuple(found[name][0] for name in ("gameVersion", "featureSet", "buildSecret")))
    return records, ambiguous

def extract_candidate(blob):
    records, ambiguous = collect_candidates(blob)
    if ambiguous or len(records) != 1:
        raise ValueError("no unique unambiguous labelled compatibility triple")
    return records.pop()

def extract(blob):
    version, feature, secret = extract_candidate(blob)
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

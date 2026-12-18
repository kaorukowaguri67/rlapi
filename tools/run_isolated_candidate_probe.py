"""Fetch a complete candidate in memory and run the isolated Go auth probe.

No candidate secret is written to disk, workflow outputs or logs.
This is opt-in and never promotes a candidate.
"""
import os
import subprocess
import sys
from independent_complete_build_evidence import SOURCE, VERSION, FEATURE, SECRET
from upstream_version import get, build_order

def select_candidate(source, deployed_build):
    records = []
    for line in source.lstrip("\ufeff").splitlines():
        fields = line.split("\t")
        record = dict(f.split("=", 1) for f in fields[1:] if "=" in f)
        version = record.get("gameVersion", "")
        feature = record.get("featureSet", "")
        secret = record.get("buildSecret", "")
        if not (VERSION.fullmatch(version) and FEATURE.fullmatch(feature) and SECRET.fullmatch(secret)):
            continue
        if record.get("build_id") != version:
            continue
        if build_order(version) < build_order(deployed_build):
            continue
        records.append((version, feature, secret))
    if not records:
        raise ValueError("no complete candidate at or above deployed build")
    newest = max(build_order(x[0]) for x in records)
    matches = [x for x in records if build_order(x[0]) == newest]
    if len(set(matches)) != 1:
        raise ValueError("conflicting latest candidates")
    return matches[0]

def main():
    from upstream_version import ORIGIN, json_get
    if os.environ.get("ENABLE_ISOLATED_PSYNET_PROBE") != "true":
        raise ValueError("explicit isolated probe opt-in required")
    if os.environ.get("CONFIRM_DEDICATED_TEST_ACCOUNT") != "true":
        raise ValueError("dedicated test account confirmation required")
    for name in ("PROBE_EPIC_AUTH_TICKET", "PROBE_EPIC_ACCOUNT_ID", "PROBE_EPIC_ACCOUNT_NAME"):
        if not os.environ.get(name):
            raise ValueError("dedicated probe account not configured")
    health = json_get(ORIGIN + "/health")
    deployed = health.get("game_build")
    if not isinstance(deployed, str) or not VERSION.fullmatch(deployed):
        raise ValueError("deployed build unavailable")
    version, feature, secret = select_candidate(get(SOURCE, limit=200000).decode("utf-8-sig"), deployed)
    env = dict(os.environ)
    env.update(CANDIDATE_GAME_VERSION=version, CANDIDATE_FEATURE_SET=feature, CANDIDATE_BUILD_SECRET=secret)
    try:
        result = subprocess.run(["go", "run", "./cmd/compatprobe"], env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                timeout=90, check=False)
    except subprocess.TimeoutExpired:
        raise ValueError("isolated probe timed out") from None
    if result.returncode != 0:
        raise ValueError("isolated candidate authentication failed")
    print("Isolated candidate authentication succeeded:", version)
    print("Promotion remains disabled; no production configuration was modified.")

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Secure candidate probe:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

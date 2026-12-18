"""Fail-closed decision gate for independently discovered PsyNet candidates.

A matching build ID is NOT proof that a candidate feature set or secret works.
This gate is deliberately read-only and cannot authorize promotion.
"""
import json
import sys
from independent_complete_build_evidence import parse
from upstream_version import ORIGIN, get, json_get, build_order

SOURCE_URL = "https://raw.githubusercontent.com/CustomRL/rl-sdk-history/main/build.txt"

def assess(candidate, health):
    build = candidate["game_version"]
    deployed = health.get("game_build")
    authenticated = health.get("authenticated") is True
    if not deployed or not isinstance(deployed, str):
        status = "deployed_build_unknown"
    elif build_order(build) < build_order(deployed):
        status = "candidate_older_than_deployed"
    elif build_order(build) == build_order(deployed):
        status = "same_build_unverified_configuration"
    else:
        status = "newer_candidate_requires_isolated_authentication"
    return {"status": status, "candidate_build": build,
            "deployed_build": deployed if isinstance(deployed, str) else None,
            "deployed_authenticated": authenticated,
            "candidate_feature_set": candidate["feature_set"],
            "candidate_secret_present": candidate["build_secret_present"],
            "candidate_secret_sha256_prefix": candidate["build_secret_sha256_prefix"],
            "candidate_authenticated": False,
            "safe_to_promote": False,
            "promotion": "blocked_pending_isolated_verification"}

def main():
    candidate = parse(get(SOURCE_URL, limit=200000).decode("utf-8-sig"))
    health = json_get(ORIGIN + "/health")
    print(json.dumps(assess(candidate, health), indent=2))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Candidate safety gate unavailable:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

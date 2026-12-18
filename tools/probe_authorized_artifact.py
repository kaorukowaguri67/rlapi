"""Opt-in isolated authentication of an authorized, local extracted artifact.

No source download, no secret printing, no deployment, no production account.
"""
import os
import pathlib
import subprocess
import sys
from offline_compatibility_extractor import MAX_BYTES, extract_candidate
from streaming_artifact_scan import MAX_FILE_SIZE, scan_file
from upstream_version import ORIGIN, build_order, json_get

def require_probe_configuration(env):
    if env.get("ENABLE_ISOLATED_PSYNET_PROBE") != "true":
        raise ValueError("explicit isolated probe opt-in required")
    if env.get("CONFIRM_DEDICATED_TEST_ACCOUNT") != "true":
        raise ValueError("dedicated test account confirmation required")
    for key in ("PROBE_EPIC_AUTH_TICKET", "PROBE_EPIC_ACCOUNT_ID", "PROBE_EPIC_ACCOUNT_NAME"):
        if not env.get(key):
            raise ValueError("dedicated test account credentials missing")

def select_artifact_candidate(blob, deployed_build):
    version, feature, secret = extract_candidate(blob)
    if build_order(version) < build_order(deployed_build):
        raise ValueError("artifact candidate older than deployed build")
    return version, feature, secret

def select_artifact_file(path, deployed_build):
    path = pathlib.Path(path)
    size = path.stat().st_size
    if not path.is_file() or not 0 < size <= MAX_FILE_SIZE:
        raise ValueError("authorized artifact missing or oversized")
    if size <= MAX_BYTES:
        return select_artifact_candidate(path.read_bytes(), deployed_build)
    version, feature, secret = scan_file(path)
    if build_order(version) < build_order(deployed_build):
        raise ValueError("artifact candidate older than deployed build")
    return version, feature, secret

def main():
    require_probe_configuration(os.environ)
    path = pathlib.Path(os.environ["AUTHORIZED_COMPAT_ARTIFACT"])
    health = json_get(ORIGIN + "/health")
    deployed = health.get("game_build")
    if not isinstance(deployed, str) or not deployed:
        raise ValueError("deployed build unknown")
    version, feature, secret = select_artifact_file(path, deployed)
    env = dict(os.environ)
    env.update(CANDIDATE_GAME_VERSION=version, CANDIDATE_FEATURE_SET=feature, CANDIDATE_BUILD_SECRET=secret)
    try:
        completed = subprocess.run(["go", "run", "./cmd/compatprobe"],
                                   env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   timeout=90, check=False)
    except subprocess.TimeoutExpired:
        raise ValueError("isolated verification timed out") from None
    if completed.returncode != 0:
        raise ValueError("isolated authentication failed")
    print("Locally extracted candidate authenticated:", version)
    print("No production promotion or deployment performed.")

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Offline isolated probe failed:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

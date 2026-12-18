"""Bounded-memory scanning of authorized large files.

Only scans; does not fetch artifacts, authenticate or promote.
"""
import pathlib
from offline_compatibility_extractor import collect_candidates

CHUNK_SIZE = 4 * 1024 * 1024
OVERLAP = 16 * 1024
MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024

def scan_file(path):
    path = pathlib.Path(path)
    size = path.stat().st_size
    if not 0 < size <= MAX_FILE_SIZE or not path.is_file():
        raise ValueError("artifact size invalid")
    # Overlapping windows prevent missing short records at chunk boundaries.
    # Preserve all candidate records and reject ambiguity across every window.
    candidates = set()
    with path.open("rb") as stream:
        previous = b""
        while True:
            chunk = stream.read(CHUNK_SIZE)
            if not chunk:
                break
            data = previous + chunk
            found, ambiguous = collect_candidates(data)
            if ambiguous:
                raise ValueError("ambiguous candidate fields in artifact")
            candidates.update(found)
            previous = data[-OVERLAP:]
    if len(candidates) != 1:
        raise ValueError("no unique candidate in scanned artifact")
    return candidates.pop()

def report_file(path):
    import hashlib
    path = pathlib.Path(path)
    version, feature, secret = scan_file(path)
    # Hash the entire input without loading it into memory. This allows later
    # verification that a candidate came from the same authorized artifact.
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(CHUNK_SIZE), b""):
            digest.update(block)
    return {"artifact_sha256": digest.hexdigest(),
            "artifact_size_bytes": path.stat().st_size,
            "game_version": version, "feature_set": feature,
            "build_secret_present": True,
            "build_secret_sha256_prefix": hashlib.sha256(secret.encode()).hexdigest()[:12],
            "validated_with_psynet": False,
            "promotion": "blocked_pending_isolated_verification",
            "extraction_method": "bounded_memory_authorized_artifact"}

if __name__ == "__main__":
    import json
    import sys
    try:
        print(json.dumps(report_file(sys.argv[1]), indent=2))
    except Exception as exc:
        print("Large artifact scan failed:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

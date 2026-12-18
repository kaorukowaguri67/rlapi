"""Bounded-memory scanning of authorized large files.

Only scans; does not fetch artifacts, authenticate or promote.
"""
import hashlib
import os
import pathlib
from offline_compatibility_extractor import collect_candidates

CHUNK_SIZE = 4 * 1024 * 1024
OVERLAP = 16 * 1024
MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024

def _scan_file_with_provenance(path):
    path = pathlib.Path(path)
    size = path.stat().st_size
    if not 0 < size <= MAX_FILE_SIZE or not path.is_file():
        raise ValueError("artifact size invalid")
    # Overlapping windows prevent missing short records at chunk boundaries.
    # Preserve all candidate records and reject ambiguity across every window.
    candidates = set()
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        initial = os.fstat(stream.fileno())
        if initial.st_size != size:
            raise ValueError("artifact changed before scan")
        previous = b""
        bytes_read = 0
        while True:
            chunk = stream.read(CHUNK_SIZE)
            if not chunk:
                break
            bytes_read += len(chunk)
            if bytes_read > size or bytes_read > MAX_FILE_SIZE:
                raise ValueError("artifact changed during scan")
            digest.update(chunk)
            data = previous + chunk
            found, ambiguous = collect_candidates(data)
            if ambiguous:
                raise ValueError("ambiguous candidate fields in artifact")
            candidates.update(found)
            previous = data[-OVERLAP:]
        if bytes_read != size:
            raise ValueError("artifact changed during scan")
        final = os.fstat(stream.fileno())
        if (initial.st_size, initial.st_mtime_ns, initial.st_ctime_ns) != (final.st_size, final.st_mtime_ns, final.st_ctime_ns):
            raise ValueError("artifact changed during scan")
    if len(candidates) != 1:
        raise ValueError("no unique candidate in scanned artifact")
    return candidates.pop(), digest.hexdigest(), size

def scan_file(path):
    candidate, _, _ = _scan_file_with_provenance(path)
    return candidate

def report_file(path):
    (version, feature, secret), artifact_sha256, size = _scan_file_with_provenance(path)
    return {"artifact_sha256": artifact_sha256,
            "artifact_size_bytes": size,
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

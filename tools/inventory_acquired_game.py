"""Inventory locally acquired Rocket League files without publishing binaries or secrets.

Fail closed on symlinks, oversized files, nonregular entries and scan ambiguity.
An inventory is NOT proof of game version or PsyNet compatibility.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

from streaming_artifact_scan import _scan_file_with_provenance, MAX_FILE_SIZE

MAX_FILES = 100000
MAX_TOTAL_BYTES = 100 * 1024**3
CANDIDATE_EXTENSIONS = {".exe", ".dll", ".bin", ".dat", ".json", ".ini", ".txt", ".log"}

def inventory(root):
    root = Path(root).absolute()
    if root.is_symlink() or not root.is_dir():
        raise ValueError("installation root must be a real directory")
    entries = []
    count = total = 0
    for current, dirs, files in os.walk(root, followlinks=False):
        for directory in dirs:
            p = Path(current) / directory
            if p.is_symlink():
                raise ValueError("symlink directory in installation")
        for name in files:
            p = Path(current) / name
            info = p.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("nonregular or hardlinked installation file")
            count += 1
            total += info.st_size
            if count > MAX_FILES or total > MAX_TOTAL_BYTES:
                raise ValueError("installation inventory exceeds limits")
            if not 0 < info.st_size <= MAX_FILE_SIZE or p.suffix.lower() not in CANDIDATE_EXTENSIONS:
                continue
            try:
                (version, feature, secret), digest, scanned_size = _scan_file_with_provenance(p)
            except ValueError:
                continue
            if p.lstat().st_ino != info.st_ino or p.lstat().st_dev != info.st_dev:
                raise ValueError("installation file replaced during scan")
            entries.append({"relative_path":p.relative_to(root).as_posix(),
                            "size_bytes":scanned_size,"sha256":digest,
                            "game_version":version,"feature_set":feature,
                            "build_secret_sha256_prefix":hashlib.sha256(secret.encode()).hexdigest()[:12]})
    return {"source":"local_authorized_epic_installation","files_seen":count,
            "total_size_bytes":total,"candidates":entries,
            "candidate_count":len(entries),"validated_with_psynet":False,
            "production_promotion":False}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("installation",type=Path)
    args=parser.parse_args()
    try:
        print(json.dumps(inventory(args.installation),indent=2))
    except (OSError,ValueError) as exc:
        print("Artifact inventory blocked:",type(exc).__name__,file=sys.stderr)
        sys.exit(1)

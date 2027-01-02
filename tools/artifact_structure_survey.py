"""Read-only structure survey for a legally acquired Rocket League installation.

Reports binary architecture and candidate metadata paths, never compatibility secrets.
No claim that an observed string is an authentic game build or PsyNet value.
"""
import argparse
import json
import os
from pathlib import Path
import stat
import struct

MAX_FILES = 100000
MAX_BYTES = 100 * 1024**3
READ_LIMIT = 1024 * 1024
INTERESTING = {".exe", ".dll", ".so", ".pak", ".utoc", ".ucas", ".manifest", ".json", ".ini"}
MACHINES = {0x8664: "x86_64", 0xaa64: "arm64", 0x14c: "x86"}

def binary_type(data):
    if data.startswith(b"\\x7fELF") and len(data) >= 20:
        return {"format": "ELF", "machine": str(struct.unpack_from("<H", data, 18)[0])}
    if data.startswith(b"MZ") and len(data) >= 64:
        offset = struct.unpack_from("<I", data, 0x3c)[0]
        if offset + 6 <= len(data) and data[offset:offset+4] == b"PE\\x00\\x00":
            machine = struct.unpack_from("<H", data, offset+4)[0]
            return {"format": "PE", "machine": MACHINES.get(machine, hex(machine))}
    return None

def survey(root):
    root = Path(root).absolute()
    if root.is_symlink() or not root.is_dir() or any(p.is_symlink() for p in root.parents):
        raise ValueError("installation root must not traverse symlinks")
    result = {"source": "local_authorized_installation", "files_seen": 0,
              "total_size_bytes": 0, "binary_samples": [], "metadata_paths": [],
              "psynet_verified": False, "build_verified": False,
              "production_promotion": False}
    for current, dirs, files in os.walk(root, followlinks=False):
        for name in dirs:
            if (Path(current)/name).is_symlink():
                raise ValueError("symlink directory")
        for name in files:
            path = Path(current)/name
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("nonregular or hardlinked file")
            result["files_seen"] += 1
            result["total_size_bytes"] += info.st_size
            if result["files_seen"] > MAX_FILES or result["total_size_bytes"] > MAX_BYTES:
                raise ValueError("inventory limits exceeded")
            suffix = path.suffix.lower()
            if suffix not in INTERESTING:
                continue
            relative = path.relative_to(root).as_posix()
            if suffix in {".manifest", ".json", ".ini"}:
                if len(result["metadata_paths"]) < 200:
                    result["metadata_paths"].append(relative)
            if suffix not in {".exe", ".dll", ".so"} or len(result["binary_samples"]) >= 200:
                continue
            with path.open("rb") as handle:
                header = handle.read(min(READ_LIMIT, info.st_size))
                if os.fstat(handle.fileno()).st_ino != info.st_ino:
                    raise ValueError("file changed during inspection")
            kind = binary_type(header)
            if kind:
                result["binary_samples"].append({"path": relative, **kind})
    return result

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("installation", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(survey(args.installation), indent=2))
    except (OSError, ValueError) as exc:
        parser.exit(1, "Survey failed: " + type(exc).__name__ + "\\n")

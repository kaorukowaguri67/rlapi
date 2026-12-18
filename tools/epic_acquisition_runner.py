"""Opt-in, entitlement-gated Epic Rocket League acquisition on an authorized runner.

Requires a preauthenticated Legendary session and an isolated, empty destination.
Does not use production secrets, publish binaries, or auto-promote build IDs.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

from epic_acquisition_gate import query_library

def acquire(destination, run=subprocess.run, entitlement=query_library):
    if os.environ.get("ENABLE_AUTHORIZED_EPIC_ACQUISITION") != "true":
        raise ValueError("explicit acquisition opt-in required")
    if os.environ.get("CONFIRM_ISOLATED_EPIC_RUNNER") != "true":
        raise ValueError("isolated runner confirmation required")
    root = Path(destination).absolute()
    if root.is_symlink() or root.exists() and (not root.is_dir() or any(root.iterdir())):
        raise ValueError("destination must be an empty, non-symlink directory")
    if not root.parent.is_dir() or root.parent.is_symlink():
        raise ValueError("destination parent must be an existing real directory")
    if shutil.disk_usage(root.parent).free < 30 * 1024**3:
        raise ValueError("insufficient free disk space (30 GiB minimum)")
    verified = entitlement()
    if verified.get("app_name") != "Sugar" or verified.get("entitled") is not True:
        raise ValueError("Rocket League entitlement not verified")
    root.mkdir(exist_ok=True, mode=0o700)
    # Legendary downloads only the entitled game. Output is suppressed to prevent
    # leaking launcher/account data into CI or public build logs.
    try:
        result = run(["legendary", "download", "Sugar", "--base-path", str(root), "--yes"],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, timeout=7200, check=False)
    except subprocess.TimeoutExpired:
        raise ValueError("authorized download timed out") from None
    if result.returncode:
        raise ValueError("authorized download failed")
    return {"source":"authorized_epic_distribution","entitlement_confirmed":True,
            "download_command_succeeded":True,"artifact_verified":False,
            "psynet_verified":False,"production_promotion":False}

if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--destination",required=True)
    args=parser.parse_args()
    try:
        print(json.dumps(acquire(args.destination)))
    except (ValueError,OSError) as exc:
        print("Epic acquisition blocked:",str(exc),file=sys.stderr)
        sys.exit(1)

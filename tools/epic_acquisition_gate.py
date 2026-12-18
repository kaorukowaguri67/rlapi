"""Fail-closed gate for a remotely provisioned, entitled Epic distribution session.

No login bypass, account automation, downloads, or secret printing.
"""
import json
import os
import pathlib
import re
import subprocess
import sys

APP = "Sugar"  # Rocket League's Epic catalog app name; must be confirmed by account listing.
MAX_OUTPUT = 8 * 1024 * 1024

def entitled_game(entries, app=APP):
    if not isinstance(entries, list):
        raise ValueError("invalid library response")
    matches = [entry for entry in entries if isinstance(entry, dict)
               and entry.get("app_name") == app and entry.get("is_dlc") is not True]
    if len(matches) != 1:
        raise ValueError("Rocket League entitlement not uniquely confirmed")
    entry = matches[0]
    if not isinstance(entry.get("app_title"), str) or "rocket league" not in entry["app_title"].lower():
        raise ValueError("catalog identity mismatch")
    return {"app_name": app, "title": entry["app_title"], "entitled": True}

def query_library(run=subprocess.run):
    result = run(["legendary", "list-games", "--json"], stdout=subprocess.PIPE,
                 stderr=subprocess.PIPE, timeout=90, check=False)
    if result.returncode or len(result.stdout) > MAX_OUTPUT:
        raise ValueError("entitlement lookup failed")
    return entitled_game(json.loads(result.stdout))

def main():
    if os.environ.get("ENABLE_AUTHORIZED_EPIC_ACQUISITION") != "true":
        raise ValueError("explicit acquisition opt-in required")
    # Authentication must already be provisioned via an authorized launcher session.
    # This command only checks entitlement; it never downloads files.
    result = query_library()
    print(json.dumps({"source":"entitled_epic_library","app_name":result["app_name"],
                      "entitled":True,"acquisition":"not_started",
                      "production_promotion":False}))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Epic acquisition gate blocked:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

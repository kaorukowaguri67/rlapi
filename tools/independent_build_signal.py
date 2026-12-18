"""Join public Steam release evidence with deployed PsyNet health, without guessing compatibility."""
import json
import re
import sys
from urllib.request import Request, urlopen
from steam_build_evidence import URL, parse
from upstream_version import ORIGIN, json_get

INTERNAL = re.compile(r"^[0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10}$")

def observe(steam_html, health):
    steam = parse(steam_html)
    internal = health.get("game_build")
    if not isinstance(internal, str) or not INTERNAL.fullmatch(internal):
        internal = None
    authenticated = health.get("authenticated") is True
    return {
        "steam_public_build_id": steam["steam_public_build_id"],
        "deployed_psynet_build_id": internal,
        "deployed_authenticated": authenticated,
        "steam_source": URL,
        "deployed_source": ORIGIN + "/health",
        "steam_build_equals_psynet_build": None,
        "feature_set": None,
        "compatibility_secret": None,
        "promotion": "report_only",
        "needs_compatibility_investigation": not authenticated,
        "note": "Steam and PsyNet build identifiers are different namespaces. Authentication proves current deployed compatibility, not future compatibility."
    }

def main():
    req = Request(URL, headers={"User-Agent": "rlapi-independent-evidence/1.0"})
    with urlopen(req, timeout=15) as response:
        if response.status != 200:
            raise ValueError("Steam source HTTP error")
        raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("Steam source exceeds limit")
    result = observe(raw.decode("utf-8"), json_get(ORIGIN + "/health"))
    report = json.dumps(result, indent=2, sort_keys=True)
    print(report)
    import os
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write("## Independent build signals\\n\\n```json\\n" + report + "\\n```\\n")
    if result["needs_compatibility_investigation"]:
        print("Deployed PsyNet authentication not confirmed; investigation required", file=sys.stderr)

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Independent build signal unavailable:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

"""Public read-only API check; no credentials or remote response bodies in logs."""
import math
import sys
import time
from datetime import datetime
from upstream_version import fresh, json_get, ORIGIN

def valid_live(health, data, now):
    if not fresh(health, data, now=now):
        return False
    try:
        for playlist in (10, 11, 13):
            row = next(r for r in data["Skills"] if r["Playlist"] == playlist)
            for field, low, high in (("Tier", 0, 22), ("Division", 0, 3), ("MatchesPlayed", 0, None)):
                value = row[field]
                if type(value) is not int or value < low or (high is not None and value > high):
                    return False
        return True
    except (KeyError, TypeError, ValueError, StopIteration):
        return False

def verify(fetch=json_get, clock=datetime.now, sleep=time.sleep, attempts=4):
    from datetime import timezone
    for index in range(attempts):
        try:
            health = fetch(ORIGIN + "/health")
            if health.get("online") is True and health.get("authenticated") is True:
                if valid_live(health, fetch(ORIGIN + "/get-skills"), clock(timezone.utc)):
                    return True
        except Exception:
            pass
        if index+1 < attempts:
            sleep(20)
    return False

if __name__ == "__main__":
    ok = verify()
    print("Live API, authenticated session and fresh competitive stats:",
          "verified" if ok else "failed or unverified", flush=True)
    sys.exit(0 if ok else 1)

"""Public read-only API check; no credentials or remote response bodies in logs."""
import json
import math
import re
import sys
import time
from datetime import datetime, timezone
from upstream_version import fresh, get, json_get, ORIGIN

def valid_live(health, data, now):
    if not fresh(health, data, now=now):
        return False
    try:
        for playlist in (10, 11, 13):
            row = next(r for r in data["Skills"] if r["Playlist"] == playlist)
            mmr = row["MMR"]
            if type(mmr) not in (int, float) or not math.isfinite(mmr) or not 0 <= mmr <= 10000:
                return False
            for field, low, high in (("Tier", 0, 22), ("Division", 0, 3), ("MatchesPlayed", 0, None)):
                value = row[field]
                if type(value) is not int or value < low or (high is not None and value > high):
                    return False
        return True
    except (KeyError, TypeError, ValueError, StopIteration):
        return False

def verify(fetch=json_get, clock=datetime.now, sleep=time.sleep, attempts=4):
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

def valid_rank(text):
    # This is the plain-text Nightbot endpoint, not an additional provider call.
    if not isinstance(text, str):
        return False
    # Match both formatRank outputs, including U and SSL without divisions.
    rank = r"(?:U|SSL|(?:GC|[BSGPDC]) I{1,3}(?: Div (?:I{1,3}|IV))?)"
    line = rank + r" \| ([0-9]{1,5}) MMR \| WS: [+-][0-9]+"
    match = re.fullmatch("1s: " + line + r" \| 2s: " + line, text)
    return match is not None and all(int(mmr) <= 10000 for mmr in match.groups())

def valid_board(data, playlist, now):
    try:
        observed = datetime.fromisoformat(data["fetched_at"].replace("Z", "+00:00"))
        age = (now - observed).total_seconds()
        return (type(data["playlist"]) is int and data["playlist"] == playlist and data["stale"] is False and
                -30 <= age <= 180 and
                isinstance(data["groups"], list) and len(data["groups"]) > 0 and
                all(isinstance(group, dict) and isinstance(group.get("players"), list) and len(group["players"]) > 0
                    and all(type(player.get("position")) is int and player["position"] > 0
                            and type(player.get("mmr")) is int and 0 <= player["mmr"] <= 10000
                            for player in group["players"]) and
                    len({player["position"] for player in group["players"]}) == len(group["players"])
                    for group in data["groups"]))
    except (KeyError, TypeError, ValueError, AttributeError):
        return False

def verify_auxiliary(fetch=get, clock=datetime.now, sleep=time.sleep):
    # One bounded retry per endpoint. Do not log response bodies or player data.
    endpoints = [("rank command", "/get-rank", 4096, lambda raw: valid_rank(raw.decode("utf-8")))]
    for playlist in (10, 11, 13):
        endpoints.append((f"leaderboard {playlist}", f"/leaderboard?playlist={playlist}",
                          2_097_152,
                          lambda raw, p=playlist: valid_board(json.loads(raw), p, clock(timezone.utc))))
    def probe(endpoint):
        _, path, limit, validate = endpoint
        try:
            return bool(validate(fetch(ORIGIN + path, limit=limit)))
        except Exception:
            return False

    results = {endpoint[0]: probe(endpoint) for endpoint in endpoints}
    failed = [endpoint for endpoint in endpoints if not results[endpoint[0]]]
    if failed:
        # Share a single delay, long enough for the leaderboard's 30s backoff.
        sleep(35)
        for endpoint in failed:
            results[endpoint[0]] = probe(endpoint)
    return results

if __name__ == "__main__":
    ok = verify()
    print("Live API, authenticated session and fresh competitive stats:",
          "verified" if ok else "failed or unverified", flush=True)
    if ok:
        results = verify_auxiliary()
        for label, verified in results.items():
            print(f"{label}: {'verified' if verified else 'failed or unverified'}", flush=True)
        ok = all(results.values())
    sys.exit(0 if ok else 1)

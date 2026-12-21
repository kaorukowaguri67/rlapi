"""Independent uptime probe. Never print URLs, remote bodies or credentials."""
import json
import os
import sys
import time
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.error import HTTPError


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(url, secret=None, payload=None, timeout=55):
    # Identify this service explicitly. The default urllib identity receives
    # Cloudflare 1010 before the receipt handler sees the request.
    headers = {
        "User-Agent": "RLAPI-Observer/1.0 (+https://github.com/kaorukowaguri67/rlapi)",
        "Accept": "application/json",
        "Cache-Control": "no-cache",
    }
    if secret:
        headers["Authorization"] = "Bearer " + secret
    data = None
    if payload:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode()
    with build_opener(NoRedirect).open(Request(url, data, headers), timeout=timeout) as response:
        body = response.read(16385)
        if response.status != 200 or len(body) > 16384:
            raise ValueError()
        return json.loads(body)


def worker(path, key, payload=None):
    origin = os.environ["WORKER_ORIGIN"].rstrip("/")
    u = urlsplit(origin)
    token = os.environ[key]
    if u.scheme != "https" or not u.hostname or u.username or u.path or u.query or u.fragment or not token:
        raise ValueError()
    return request(origin + "/internal/" + path, token, payload)


def valid_report(report, now):
    sampled = report["sampled_at"]
    if report["success"] is not True or type(sampled) is not int or abs(now-sampled)>120:
        return False
    jobs = report["collectors"]
    if not {"mmr", "rankings"}.issubset({job["name"] for job in jobs}):
        return False
    for job in jobs:
        limit = {"mmr":300, "backup":691200}.get(job["name"],93600)
        success = job.get("last_success")
        if (job.get("status") != "ok" or type(success) is not int or
                success != job.get("last_attempt") or not 0 <= sampled-success <= limit):
            return False
    return True


def receipt_error_class(error):
    """Classify without inspecting the response body or leaking headers."""
    content_type = error.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
    # JSON alone cannot identify the source. These markers are diagnostic
    # only and never affect authentication, retry policy or success.
    if error.headers.get("cf-mitigated") == "challenge":
        return "challenge-marked"
    if error.headers.get("X-RLAPI-Receipt") == "v1":
        return "receipt-route-marked"
    return "unmarked-json" if content_type == "application/json" else "unmarked-other"


def check(name, test):
    start = time.monotonic()
    try:
        ok = test() is True
    except Exception:
        ok = False
    print(name, "verified" if ok else "failed or unverified", round((time.monotonic()-start)*1000), "ms")
    return ok


def render():
    for attempt in range(3):
        data = request("https://rocket-league-api.onrender.com/health", timeout=55 if attempt == 0 else 15)
        if data.get("online") is not True:
            return False
        if data.get("authenticated") is True:
            return True
        if data.get("authenticated") is not None or data.get("busy") is not True:
            return False
        if attempt < 2:
            time.sleep(2)
    return False


if __name__ == "__main__":
    if sys.argv[1:] == ["receipt"]:
        status = "ok" if os.environ.get("JOB_RESULT") == "success" else "failed"
        def report_receipt():
            try:
                return worker("backup-receipt", "BACKUP_RECEIPT_SECRET", {"status":status}).get("success")
            except HTTPError as error:
                # Only an HTTP status code: never log headers, URL, or response bodies.
                print("Backup receipt HTTP status", error.code)
                # The Worker route returns JSON with 401/400/405/503, never 403.
                # Distinguish a non-Worker edge response without reading its body.
                print("Backup receipt response class", receipt_error_class(error))
                return False
        ok = check("Backup receipt", report_receipt)
    else:
        ok = check("Render and Epic", render)
        ok &= check("Worker, D1 and jobs", lambda: valid_report(
                    worker("monitor","MONITOR_SECRET"), time.time()))
    sys.exit(0 if ok else 1)

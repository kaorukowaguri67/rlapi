"""Read-only Cloudflare D1 export. Emit only encrypted, restore-tested artifacts."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


api = build_opener(NoRedirect)
# Compare the immutable prefix only. Later appends and confirmation updates
# can legitimately race the export. Never log player IDs or query results.
SUMMARY = """SELECT playlist_id, COUNT(*) AS n, MIN(observed_at) AS first_at,
MAX(observed_at) AS last_at, MAX(mmr) AS peak, SUM(mmr) AS total,
MAX(id) AS high FROM mmr_history WHERE id<=? GROUP BY playlist_id ORDER BY playlist_id"""


def baseline(endpoint, headers):
    query = SUMMARY.replace("WHERE id<=?", "")
    req = Request(endpoint.rsplit("/", 1)[0]+"/query", json.dumps({"sql": query}).encode(), headers)
    with api.open(req, timeout=45) as response:
        result = json.load(response)
    if not result.get("success") or not result["result"][0].get("success"):
        raise ValueError("baseline unavailable")
    rows = result["result"][0]["results"]
    if not rows or not all(isinstance(r["high"], int) for r in rows):
        raise ValueError("missing history")
    return rows


def preflight():
    """Fail before contacting D1 if required backup configuration is absent."""
    if os.environ.get("D1_BACKUP_COMPRESSION", "BZIP2") not in {"ZIP", "BZIP2"}:
        raise ValueError("invalid_backup_compression")
    for key in ("CLOUDFLARE_ACCOUNT_ID", "D1_DATABASE_ID", "D1_EXPORT_TOKEN", "BACKUP_PUBLIC_KEY_FILE"):
        if not os.environ.get(key, "").strip():
            raise ValueError("missing_" + key.lower())
    recipient = Path(os.environ["BACKUP_PUBLIC_KEY_FILE"])
    if not recipient.is_file() or not recipient.read_bytes().strip():
        raise ValueError("missing_backup_recipient")
    # Validate the recipient before exporting sensitive data. A nonempty but
    # malformed or expired key must not cause a late failure after D1 export.
    try:
        inspected = subprocess.run(
            ["gpg", "--batch", "--with-colons", "--show-keys", str(recipient)],
            check=True, capture_output=True, text=True, timeout=15,
        )
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise ValueError("invalid_backup_recipient") from exc
    # A usable encryption subkey does not make a revoked or expired primary
    # key usable. GPG --with-colons fields: validity=1, expiry=6, caps=11.
    now = int(time.time())
    primary_valid = False
    usable = False
    for line in inspected.stdout.splitlines():
        fields = line.split(":")
        if len(fields) <= 11:
            continue
        kind, validity, expiry, capabilities = fields[0], fields[1], fields[6], fields[11]
        if kind not in ("pub", "sub"):
            continue
        active = validity not in ("e", "r", "d", "i") and (
            not expiry or (expiry.isdigit() and int(expiry) > now)
        )
        if kind == "pub":
            primary_valid = active
        if primary_valid and active and "e" in capabilities:
            usable = True
    if not usable:
        raise ValueError("unusable_encryption_key")


def export(path):
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    database = os.environ["D1_DATABASE_ID"]
    if not re.fullmatch("[a-f0-9]{32}", account) or not re.fullmatch("[a-f0-9-]{36}", database):
        raise ValueError("invalid target")
    endpoint = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{database}/export"
    headers = {"Authorization": "Bearer " + os.environ["D1_EXPORT_TOKEN"],
               "Content-Type": "application/json"}
    expected = baseline(endpoint, headers)
    payload = {"output_format": "polling"}
    for delay in [0, 2, 4, 8] + [15] * 24:
        time.sleep(delay)
        with api.open(Request(endpoint, json.dumps(payload).encode(), headers), timeout=45) as response:
            envelope = json.load(response)
        result = envelope["result"]
        if not envelope["success"] or result.get("status") == "error":
            raise ValueError("export failed")
        if result.get("status") == "complete":
            signed = result["result"]["signed_url"]
            if urlsplit(signed).scheme != "https":
                raise ValueError("invalid export URL")
            # Do not send the API token to the storage host.
            with api.open(signed, timeout=120) as response, path.open("xb") as output:
                shutil.copyfileobj(response, output)
            return expected
        payload["current_bookmark"] = result["at_bookmark"]
    raise TimeoutError("export did not complete")


def verify(path, expected=None):
    # An isolated restore never writes to the live D1 database.
    with tempfile.TemporaryDirectory() as folder:
        db = sqlite3.connect(str(Path(folder) / "restore.db"))
        try:
            db.execute("PRAGMA trusted_schema=OFF")
            db.set_authorizer(lambda op, *_: sqlite3.SQLITE_DENY if op in
                              (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH) else sqlite3.SQLITE_OK)
            db.executescript(path.read_text())
            if db.in_transaction or db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("incomplete restore")
            if db.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("broken references")
            if expected is not None:
                high = max(row["high"] for row in expected)
                cursor = db.execute(SUMMARY, (high,))
                actual = [dict(zip([col[0] for col in cursor.description], row)) for row in cursor]
                if actual != expected:
                    raise ValueError("history reconciliation failed")
            for table in ("mmr_history", "ranking_daily_snapshot", "rank_peaks", "collector_health"):
                count = db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]
                if table == "mmr_history" and not count:
                    raise ValueError("empty history")
                print(table, count)
        finally:
            db.close()


def seal(path, compression=None):
    if compression is None:
        compression = os.environ.get("D1_BACKUP_COMPRESSION", "BZIP2")
    if compression not in {"ZIP", "BZIP2"}:
        raise ValueError("invalid_backup_compression")
    dest = Path("history.sql.gpg")
    subprocess.run(["gpg", "--batch", "--compress-algo", compression, "--trust-model", "always", "--recipient-file",
                    os.environ["BACKUP_PUBLIC_KEY_FILE"], "--output", str(dest),
                    "--encrypt", str(path)], check=True, stderr=subprocess.DEVNULL)
    with dest.open("rb") as encrypted:
        checksum = hashlib.file_digest(encrypted, "sha256").hexdigest()
    Path("history.sha256").write_text(f"{checksum}  {dest.name}\n")


if __name__ == "__main__":
    os.umask(0o077)
    stage = "invocation"
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "--verify":
            stage = "isolated_restore"
            verify(Path(sys.argv[2]))
        elif len(sys.argv) == 1:
            with tempfile.TemporaryDirectory() as temp:
                dump = Path(temp) / "history.sql"
                stage = "preflight"
                preflight()
                stage = "cloudflare_export"
                expected = export(dump)
                stage = "isolated_restore"
                verify(dump, expected)
                stage = "encryption"
                seal(dump)
        else:
            raise ValueError("invalid invocation")
    except Exception as error:
        # Only static stage names and exception classes are safe for CI logs.
        # Never print exception messages: they may include signed URLs or SQL.
        safe_reasons = {"missing_cloudflare_account_id", "missing_d1_database_id",
                        "missing_d1_export_token", "missing_backup_public_key_file",
                        "missing_backup_recipient", "invalid_backup_recipient",
                        "unusable_encryption_key"}
        reason = str(error) if stage == "preflight" and str(error) in safe_reasons else type(error).__name__
        sys.exit("Backup failed at " + stage + ": " + reason)

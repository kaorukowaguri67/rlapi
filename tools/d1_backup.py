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
from urllib.request import Request, urlopen


def export(path):
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    database = os.environ["D1_DATABASE_ID"]
    if not re.fullmatch("[a-f0-9]{32}", account) or not re.fullmatch("[a-f0-9-]{36}", database):
        raise ValueError("invalid target")
    endpoint = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{database}/export"
    headers = {"Authorization": "Bearer " + os.environ["D1_EXPORT_TOKEN"],
               "Content-Type": "application/json"}
    payload = {"output_format": "polling"}
    for delay in [0, 2, 4, 8] + [15] * 24:
        time.sleep(delay)
        with urlopen(Request(endpoint, json.dumps(payload).encode(), headers), timeout=45) as response:
            envelope = json.load(response)
        result = envelope["result"]
        if not envelope["success"] or result.get("status") == "error":
            raise ValueError("export failed")
        if result.get("status") == "complete":
            signed = result["result"]["signed_url"]
            if urlsplit(signed).scheme != "https":
                raise ValueError("invalid export URL")
            # Do not send the API token to the storage host.
            with urlopen(signed, timeout=120) as response, path.open("xb") as output:
                shutil.copyfileobj(response, output)
            return
        payload["current_bookmark"] = result["at_bookmark"]
    raise TimeoutError("export did not complete")


def verify(path):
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
            for table in ("mmr_history", "ranking_daily_snapshot", "rank_peaks", "collector_health"):
                count = db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]
                if table == "mmr_history" and not count:
                    raise ValueError("empty history")
                print(table, count)
        finally:
            db.close()


def seal(path):
    dest = Path("history.sql.gpg")
    subprocess.run(["gpg", "--batch", "--trust-model", "always", "--recipient-file",
                    os.environ["BACKUP_PUBLIC_KEY_FILE"], "--output", str(dest),
                    "--encrypt", str(path)], check=True, stderr=subprocess.DEVNULL)
    with dest.open("rb") as encrypted:
        checksum = hashlib.file_digest(encrypted, "sha256").hexdigest()
    Path("history.sha256").write_text(f"{checksum}  {dest.name}\n")


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "--verify":
            verify(Path(sys.argv[2]))
        elif len(sys.argv) == 1:
            with tempfile.TemporaryDirectory() as temp:
                dump = Path(temp) / "history.sql"
                export(dump)
                verify(dump)
                seal(dump)
        else:
            raise ValueError("invalid invocation")
    except Exception as error:
        # Exception strings may include signed URLs or SQL fragments.
        sys.exit("Backup failed: " + type(error).__name__)

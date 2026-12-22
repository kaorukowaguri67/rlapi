"""Measure encrypted backup and restore on synthetic history with an ephemeral recipient."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import resource
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

from benchmark import FIXTURE, LEGACY
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from d1_backup import seal


def cpu():
    times = resource.getrusage(resource.RUSAGE_CHILDREN)
    return time.process_time()+times.ru_utime+times.ru_stime


def timed(operation):
    clock,used=time.perf_counter(),cpu()
    operation()
    return {"wall_s":round(time.perf_counter()-clock,3),"cpu_s":round(cpu()-used,3)}


def checksum(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source,"sha256").digest()


def benchmark(n, folder):
    sql=folder/"source.sql"
    with sqlite3.connect(":memory:") as db:
        db.executescript(LEGACY)
        db.execute(FIXTURE,(n,))
        with sql.open("w") as out:
            for line in db.iterdump():
                out.write(line+"\n")
    digest=checksum(sql)
    result={"matches":n,"sql_bytes":sql.stat().st_size}
    for method in ("ZIP","BZIP2"):
        dest, decoded = Path("history.sql.gpg"), folder/"decoded.sql"
        assembly=timed(lambda:seal(sql,compression=method))
        decryption=timed(lambda:subprocess.run(["gpg","--batch","--output",str(decoded),
                                                "--decrypt",str(dest)],check=True,stderr=subprocess.DEVNULL))
        assert checksum(decoded)==digest
        def restore():
            runner=shutil.which("sqlite3")
            if runner:
                with decoded.open("rb") as source:
                    subprocess.run([runner,str(folder/"restored.db")],stdin=source,check=True)
                with sqlite3.connect(folder/"restored.db") as db:
                    assert db.execute("PRAGMA integrity_check").fetchone()==("ok",)
                    assert db.execute("SELECT count(*) FROM mmr_history").fetchone()==(n,)
                (folder/"restored.db").unlink()
            else:
                with sqlite3.connect(":memory:") as db:
                    db.executescript(decoded.read_text())
                    assert db.execute("PRAGMA integrity_check").fetchone()==("ok",)
                    assert db.execute("SELECT count(*) FROM mmr_history").fetchone()==(n,)
        restore_timing=timed(restore)
        result[method]={"bytes":dest.stat().st_size,"encrypt":assembly,"decrypt":decryption,"sqlite_restore_check":restore_timing}
        dest.unlink()
        decoded.unlink()
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sizes",nargs="*",type=int,default=[50,1000,10000,100000,1000000])
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="rlapi-backup-bench-") as directory:
        os.chdir(directory)
        os.mkdir("gpg",mode=0o700)
        os.environ["GNUPGHOME"]=str(Path("gpg").resolve())
        os.environ["BACKUP_PUBLIC_KEY_FILE"]=str(Path("recipient.asc").resolve())
        subprocess.run(["gpg","--batch","--pinentry-mode","loopback","--passphrase","",
                        "--quick-generate-key","Storage Fixture <fixture@example.invalid>","rsa2048","encr","1d"],
                       check=True,stderr=subprocess.DEVNULL)
        subprocess.run(["gpg","--armor","--output","recipient.asc","--export","fixture@example.invalid"],check=True)
        for size in args.sizes:
            with tempfile.TemporaryDirectory(dir=directory) as folder:
                print(json.dumps(benchmark(size,Path(folder))),flush=True)
        subprocess.run(["gpgconf","--kill","gpg-agent"],check=True)

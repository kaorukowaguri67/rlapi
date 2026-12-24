"""Time clustered/covering SQL layouts and bounded lossless archive segments."""
import argparse
import gzip
import json
from pathlib import Path
import sqlite3
import tempfile
import time

from benchmark import BACKFILL, COMPACT, FIXTURE, LEGACY, ROOT, sizes, timing

CLUSTERED = (ROOT/"clustered.sql").read_text()
COVERING = """DROP INDEX audit_history_lookup;
CREATE INDEX audit_history_lookup ON audit_history(
 player,playlist_id,observed_at DESC,id DESC,mmr,last_confirmed_at);"""


def archive(db):
    raw=packed=0
    build=restore=0.0
    largest=0
    cur=db.execute("SELECT * FROM audit_history_legacy ORDER BY id")
    while batch:=cur.fetchmany(1024):
        start=time.process_time()
        data=json.dumps(batch,separators=(",",":"),allow_nan=False).encode()
        blob=gzip.compress(data,compresslevel=6,mtime=0)
        build+=time.process_time()-start
        start=time.process_time()
        decoded=gzip.decompress(blob)
        assert decoded==data and [tuple(row) for row in json.loads(decoded)]==batch
        restore+=time.process_time()-start
        largest=max(largest,len(blob))
        raw+=len(data)
        packed+=len(blob)
    return {"json_bytes":raw,"gzip_bytes":packed,"largest_segment_bytes":largest,
            "encode_cpu_s":round(build,3),"decode_verify_cpu_s":round(restore,3)}


def measure(db, table, key, player, query_table=None):
    qtable=query_table or table
    pkey="player_id" if query_table else key
    pvalue=f"{1:032x}" if query_table else player
    queries={
      "projected_page":(f"SELECT * FROM {qtable} WHERE {pkey}=? AND (observed_at,id)>(?,?) ORDER BY observed_at,id LIMIT 1001",(pvalue,1797260400,0)),
      "latest_state":(f"SELECT mmr,observed_at,last_confirmed_at FROM {table} WHERE {key}=? AND playlist_id=? ORDER BY observed_at DESC,id DESC LIMIT 1",(player,10)),
      "aggregate":(f"SELECT count(*),max(mmr),min(observed_at) FROM {table} WHERE {key}=? AND playlist_id=?",(player,10)),
      "revision":(f"SELECT max(id) FROM {table}",()),
    }
    results={}
    for name,(sql,values) in queries.items():
        results[name]={**timing(db,sql,values),"plan":[x[3] for x in db.execute("EXPLAIN QUERY PLAN "+sql,values)]}
    return {"bytes":db.execute("PRAGMA page_count").fetchone()[0]*4096,"objects":sizes(db),"queries":results}


def run(folder, n):
    legacy_path=folder/"legacy.db"
    with sqlite3.connect(legacy_path) as legacy:
        legacy.executescript(LEGACY)
        legacy.execute(FIXTURE,(n,))
    results={}
    with sqlite3.connect(legacy_path) as legacy:
        results["legacy"]=measure(legacy,"mmr_history","player_id",f"{1:032x}")
    for name,schema in (("numeric",COMPACT),("clustered",CLUSTERED),("covering",CLUSTERED+COVERING)):
        with sqlite3.connect(folder/(name+".db")) as db:
            db.execute("ATTACH DATABASE ? AS old",(str(legacy_path),))
            db.execute("PRAGMA foreign_keys=ON")
            start=time.process_time()
            db.executescript("BEGIN;"+schema+BACKFILL+"COMMIT;")
            cpu=time.process_time()-start
            for a,b in (("mmr_history","audit_history_legacy"),("audit_history_legacy","mmr_history")):
                assert db.execute(f"SELECT * FROM {a} EXCEPT SELECT * FROM {b} LIMIT 1").fetchone() is None
            db.execute("DETACH DATABASE old")
            results[name]=measure(db,"audit_history","player",1,"audit_history_legacy")
            results[name]["build_cpu_s"]=round(cpu,3)
            if name=="clustered":
                results[name]["archive_segments"]=archive(db)
    return results


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sizes",nargs="*",type=int,default=[50,1000,10000,100000,1000000])
    for n in parser.parse_args().sizes:
        with tempfile.TemporaryDirectory(prefix="rlapi-layouts-") as d:
            print(json.dumps({"matches":n,"layouts":run(Path(d),n)}),flush=True)

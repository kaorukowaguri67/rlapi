"""Offline SQL benchmark. Synthetic evidence only, no network or D1 writes."""
import bz2
import gzip
import io
import json
from pathlib import Path
import sqlite3
import statistics
import tempfile
import time

ROOT = Path(__file__).resolve().parent
COMPACT = (ROOT / "compact.sql").read_text()
BACKFILL = (ROOT / "backfill.sql").read_text()
LEGACY = """
CREATE TABLE mmr_history (
 id INTEGER PRIMARY KEY, player_id TEXT NOT NULL, playlist_id INTEGER NOT NULL,
 mmr INTEGER NOT NULL, observed_at INTEGER NOT NULL, raw_mmr REAL, tier INTEGER,
 division INTEGER, matches_played INTEGER, win_streak INTEGER, placement_matches INTEGER,
 season TEXT, mu REAL, sigma REAL, reward_level INTEGER, reward_wins INTEGER,
 last_confirmed_at INTEGER);
CREATE INDEX history_pages ON mmr_history(player_id,observed_at,id);
CREATE INDEX mmr_history_lookup ON mmr_history(player_id,playlist_id,observed_at DESC,id DESC);
"""
FIXTURE = """
WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<?)
INSERT INTO mmr_history
SELECT i, printf('%032x', 1+(i-1)%50), CASE (i-1)/50%3 WHEN 0 THEN 10 WHEN 1 THEN 11 ELSE 13 END,
 1200+i%550,1797260400+i*60,1200.25+i%550,18,2,
 CASE WHEN i%101<>0 THEN ((i-1)/150)%1000 END, i%7-3,0,
 CASE WHEN i%97<>0 THEN 'Season '||(24+(i-1)/150000) END,
 70.25,2.5,18,3,CASE WHEN i%5<>0 THEN 1797260400+i*60+15 END FROM seq
"""
LATEST = """
CREATE TABLE audit_latest(
 player INTEGER NOT NULL, playlist_id INTEGER NOT NULL,
 history_id INTEGER NOT NULL REFERENCES audit_history(id), PRIMARY KEY(player,playlist_id)
) WITHOUT ROWID;
INSERT INTO audit_latest SELECT player,playlist_id,max(id) FROM audit_history GROUP BY player,playlist_id;
"""


def sizes(db):
    return {name:[pages,size] for name,pages,size in db.execute(
        "SELECT name,count(*),sum(pgsize) FROM dbstat GROUP BY name ORDER BY name")}


def timing(db, query, args):
    wall, cpu = [], []
    for _ in range(21):
        start, used = time.perf_counter_ns(), time.process_time_ns()
        db.execute(query,args).fetchall()
        wall.append((time.perf_counter_ns()-start)/1000)
        cpu.append((time.process_time_ns()-used)/1000)
    return {"p50_us":round(statistics.median(wall),1),"p95_us":round(sorted(wall)[19],1),
            "cpu_us":round(statistics.median(cpu),1)}


def dump_sizes(db):
    gz, raw = io.BytesIO(), 0
    bzip, compressed = bz2.BZ2Compressor(9), 0
    start = time.process_time()
    with gzip.GzipFile(fileobj=gz,mode="wb",compresslevel=6,mtime=0) as out:
        for line in db.iterdump():
            data = (line+"\n").encode()
            raw += len(data)
            out.write(data)
            compressed += len(bzip.compress(data))
    return {"sql":raw,"gzip6":gz.tell(),"bzip2_9":compressed+len(bzip.flush()),
            "dump_and_compress_cpu_s":round(time.process_time()-start,3)}


def measurements(db, variant, n):
    legacy = variant == "legacy"
    table, key = ("mmr_history","player_id") if legacy else ("audit_history","player")
    player = f"{1:032x}" if legacy else 1
    queries = {
        "page": (f"SELECT * FROM {table} WHERE {key}=? AND observed_at>? ORDER BY observed_at,id LIMIT 1001",
                 (player,1797260400)),
        "latest": (f"SELECT * FROM {table} WHERE {key}=? AND playlist_id=? ORDER BY observed_at DESC,id DESC LIMIT 1",
                   (player,10)),
        "aggregate": (f"SELECT count(*),max(mmr),min(observed_at) FROM {table} WHERE {key}=? AND playlist_id=?",
                      (player,10)),
    }
    if variant == "latest":
        queries["latest"] = ("SELECT h.* FROM audit_latest l JOIN audit_history h ON h.id=l.history_id "
                             "WHERE l.player=? AND l.playlist_id=?", (1,10))
    result = {k:timing(db,*query) for k,query in queries.items()}
    for k,(q,p) in queries.items():
        result[k]["plan"] = [row[3] for row in db.execute("EXPLAIN QUERY PLAN "+q,p)]
    player_rows = (n+49)//50
    per_mode = (player_rows+2)//3
    result["row_visits_model"] = [min(player_rows,1001),
                                  1 if variant != "one_index" else max(1,min(3,player_rows)),
                                  player_rows if variant == "one_index" else per_mode]
    metrics = sizes(db)
    pages = db.execute("PRAGMA page_count").fetchone()[0]
    return {"pages":pages,"bytes":pages*4096,"objects":metrics,"queries":result}


def experiment(n, folder, backups=True):
    legacy = sqlite3.connect(folder/"legacy.db")
    legacy.executescript(LEGACY)
    start = time.process_time()
    legacy.execute(FIXTURE,(n,))
    legacy.commit()
    legacy_cpu = time.process_time()-start
    options = {"legacy":measurements(legacy,"legacy",n)}
    if backups:
        options["legacy"]["backup"] = dump_sizes(legacy)
    options["legacy"]["build_cpu_s"] = round(legacy_cpu,3)
    compact = sqlite3.connect(folder/"compact.db")
    compact.execute("ATTACH DATABASE ? AS old",(str(folder/"legacy.db"),))
    compact.execute("PRAGMA foreign_keys=ON")
    start = time.process_time()
    compact.executescript("BEGIN;"+COMPACT+BACKFILL+"COMMIT;")
    options["numeric"] = measurements(compact,"numeric",n)
    options["numeric"]["build_cpu_s"] = round(time.process_time()-start,3)
    assert compact.execute("PRAGMA foreign_key_check").fetchone() is None
    for a,b in [("mmr_history","audit_history_legacy"),("audit_history_legacy","mmr_history")]:
        assert compact.execute(f"SELECT * FROM {a} EXCEPT SELECT * FROM {b} LIMIT 1").fetchone() is None
    compact.execute("DETACH DATABASE old")
    if backups:
        options["numeric"]["backup"] = dump_sizes(compact)
    # Separate candidate copies preserve the normalized baseline for comparison.
    for variant in ("one_index","latest"):
        target = sqlite3.connect(folder/(variant+".db"))
        compact.backup(target)
        target.execute("DROP INDEX audit_history_lookup")
        if variant == "latest":
            target.executescript(LATEST)
        target.execute("VACUUM")
        options[variant] = measurements(target,variant,n)
        target.close()
    compact.close()
    legacy.close()
    for variant, filename in (("legacy","legacy.db"),("numeric","compact.db"),
                              ("one_index","one_index.db"),("latest","latest.db")):
        options[variant]["append_confirm"] = write_sample(folder/filename, variant, n)
    return options


def write_sample(path, variant, n):
    """One transaction per append and confirmation, with a fresh WAL per run."""
    db=sqlite3.connect(path)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA wal_autocheckpoint=0")
    table = "mmr_history" if variant == "legacy" else "audit_history"
    player = f"{1:032x}" if variant == "legacy" else 1
    season = "Season 24" if variant == "legacy" else 1
    start,used=time.perf_counter(),time.process_time()
    for i in range(1,51):
        at=1797260400+(n+i)*60
        with db:
            db.execute(f"INSERT INTO {table} VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                       (n+i,player,10,1400,at,1400.5,18,2,n+i,2,0,season,70.25,2.5,18,3,None))
            if variant=="latest":
                db.execute("INSERT INTO audit_latest VALUES(?,?,?) ON CONFLICT(player,playlist_id) "
                           "DO UPDATE SET history_id=excluded.history_id",(player,10,n+i))
        with db:
            db.execute(f"UPDATE {table} SET last_confirmed_at=? WHERE id=?",(at+15,n+i))
    wall,cpu=time.perf_counter()-start,time.process_time()-used
    wal=path.with_name(path.name+"-wal").stat().st_size
    changed=db.total_changes
    db.close()
    return {"logical_changes":changed,"wal_bytes":wal,"cpu_ms":round(cpu*1000,2),
            "wall_ms":round(wall*1000,2),"index_inclusive_write_model":
            changed+50*(2 if variant in ("legacy","numeric") else 1)}


def json_experiment(n):
    result = {}
    for name in ("inline","interned"):
        db = sqlite3.connect(":memory:")
        if name == "inline":
            db.executescript("CREATE TABLE events(id INTEGER PRIMARY KEY,payload TEXT NOT NULL);")
            sql = "INSERT INTO events SELECT i,json_object('rank',1+i%10,'bins',json(?)) FROM seq"
        else:
            db.executescript("CREATE TABLE bodies(id INTEGER PRIMARY KEY,payload TEXT NOT NULL UNIQUE);"
                             "CREATE TABLE events(id INTEGER PRIMARY KEY,body INTEGER NOT NULL REFERENCES bodies);")
            db.executemany("INSERT INTO bodies VALUES (?,?)",[(i,json.dumps({"rank":i,"bins":list(range(60))},separators=(",",":"))) for i in range(1,11)])
            sql = "INSERT INTO events SELECT i,1+i%10 FROM seq"
        query = "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<?) "
        start=time.process_time()
        db.execute(query+sql,(n,json.dumps(list(range(60)))) if name=="inline" else (n,))
        db.commit()
        size=db.execute("PRAGMA page_count").fetchone()[0]*4096
        read="SELECT payload FROM events WHERE id=?" if name=="inline" else "SELECT payload FROM events JOIN bodies ON bodies.id=events.body WHERE events.id=?"
        result[name]={"bytes":size,"build_cpu_s":round(time.process_time()-start,3),"read":timing(db,read,(n,))}
        db.close()
    return result


if __name__ == "__main__":
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sizes",type=int,nargs="*",default=[50,1000,10000,100000,1000000])
    parser.add_argument("--no-backup",action="store_true")
    opts=parser.parse_args()
    for n in opts.sizes:
        with tempfile.TemporaryDirectory(prefix="rlapi-storage-") as directory:
            print(json.dumps({"matches":n,"history":experiment(n,Path(directory),not opts.no_backup),"repeated_json":json_experiment(n)}),flush=True)

"""Build a normalized history shadow in a local snapshot. The legacy table stays authoritative."""
import argparse
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parent
TABLES = ("mmr_history", "audit_history_legacy")


def migrate(db, layout="numeric"):
    schemas = {"numeric": "compact.sql", "clustered": "clustered.sql"}
    if layout not in schemas:
        raise ValueError("Unknown shadow layout")
    if db.in_transaction:
        raise ValueError("Finish the caller transaction before building the shadow")
    db.execute("PRAGMA foreign_keys=ON")
    # executescript commits any previous transaction, so open our own inside it.
    try:
        db.executescript("BEGIN IMMEDIATE;"+(ROOT/schemas[layout]).read_text()+(ROOT/"backfill.sql").read_text())
        if db.execute("PRAGMA foreign_key_check(audit_history)").fetchone():
            raise ValueError("Broken history reference")
        for original, projected in (TABLES,TABLES[::-1]):
            if db.execute(f"SELECT * FROM {original} EXCEPT SELECT * FROM {projected} LIMIT 1").fetchone():
                raise ValueError("History evidence differs")
        db.commit()
    except BaseException:
        db.rollback()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path, help="Local restored SQLite snapshot")
    parser.add_argument("output", type=Path, help="New SQLite file, leaving the snapshot intact")
    parser.add_argument("--layout", choices=("numeric", "clustered"), default="numeric")
    opts = parser.parse_args()
    if not opts.snapshot.is_file():
        parser.error("snapshot must already exist")
    with opts.output.open("xb"):
        pass
    source = sqlite3.connect(opts.snapshot.resolve().as_uri()+"?mode=ro",uri=True)
    target = sqlite3.connect(opts.output)
    try:
        source.backup(target)
        migrate(target, opts.layout)
        print("Shadow verified. Read audit_history_legacy for comparison or continue using mmr_history to roll back.")
    finally:
        target.close()
        source.close()


if __name__ == "__main__":
    main()

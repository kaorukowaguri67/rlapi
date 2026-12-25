"""Verify a non-destructive SQLite shadow migration and rollback."""
import importlib.util
from pathlib import Path
import sqlite3
import unittest

ROOT = Path(__file__).resolve().parent / "storage-audit"

def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / (name+".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

benchmark = load("benchmark")
migrate = load("migrate").migrate


class StorageShadow(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript(benchmark.LEGACY)
        self.db.execute(benchmark.FIXTURE, (250,))
        self.db.executescript("""
          UPDATE mmr_history SET season='legacy label', win_streak=-7 WHERE id=4;
          UPDATE mmr_history SET observed_at=(SELECT observed_at FROM mmr_history WHERE id=1)
            WHERE id=151;
          UPDATE mmr_history SET raw_mmr=NULL,last_confirmed_at=NULL WHERE id=151;
          UPDATE mmr_history SET season=NULL,matches_played=NULL WHERE id=152;
        """)

    def legacy(self):
        return self.db.execute("SELECT * FROM mmr_history ORDER BY id").fetchall()

    def test_lossless_shadow_and_read_rollback(self):
        before = self.legacy()
        migrate(self.db)
        query = "SELECT * FROM {} WHERE observed_at>=? ORDER BY observed_at,id"
        for table in ("mmr_history","audit_history_legacy"):
            projected = self.db.execute(query.format(table),(1797260400,)).fetchall()
            self.assertEqual(sorted(before,key=lambda r:(r[4],r[0])),projected)
        self.db.execute("UPDATE mmr_history SET last_confirmed_at=observed_at+30 WHERE id=151")
        self.assertEqual(self.legacy()[150][-1],self.legacy()[150][4]+30)
        self.assertEqual(self.db.execute("SELECT last_confirmed_at FROM audit_history_legacy WHERE id=151").fetchone(),(None,))

    def test_failed_backfill_rolls_back_all_new_objects(self):
        before = self.legacy()
        def authorize(op, table, *_):
            return sqlite3.SQLITE_DENY if op == sqlite3.SQLITE_INSERT and table == "audit_history" else sqlite3.SQLITE_OK
        self.db.set_authorizer(authorize)
        with self.assertRaises(sqlite3.DatabaseError):
            migrate(self.db)
        self.db.set_authorizer(None)
        self.assertFalse(self.db.in_transaction)
        self.assertEqual(self.legacy(),before)
        self.assertFalse(self.db.execute("SELECT name FROM sqlite_schema WHERE name LIKE 'audit_%'").fetchone())
        migrate(self.db)
        self.assertEqual(self.legacy(),before)

    def test_clustered_layout_preserves_global_revision_and_rolls_back(self):
        before = self.legacy()
        migrate(self.db, "clustered")
        self.assertEqual(self.db.execute("SELECT * FROM audit_history_legacy ORDER BY id").fetchall(), before)
        self.assertEqual(self.db.execute("SELECT MAX(id) FROM audit_history").fetchone(), (250,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO audit_history SELECT id,player,playlist_id,mmr,observed_at+1,"
                            "raw_mmr,tier,division,matches_played,win_streak,placement_matches,season,"
                            "mu,sigma,reward_level,reward_wins,last_confirmed_at FROM audit_history WHERE id=1")
        self.db.rollback()
        self.assertEqual(self.legacy(), before)

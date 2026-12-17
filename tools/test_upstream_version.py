import unittest
from datetime import datetime, timezone
from upstream_version import config, plan, fresh

def fixture(version="261208.8323.537086", feature="PrimeUpdate61_TEST", secret="A"*64):
    return ('package rlapi\nconst (\n'
            f' gameVersion = "{version}"\n featureSet = "{feature}"\n'
            f' buildSecret = "{secret}"\n)\nfunc keep() {{}}\n')

class UpstreamVersionTests(unittest.TestCase):
    def test_same(self):
        src = fixture()
        self.assertEqual(plan(src, src), (src, False))

    def test_only_three_fields(self):
        old = fixture()
        new = fixture("261220.1.2", "PrimeUpdate62_TEST", "B"*64)
        updated, changed = plan(old, new + "func unrelated() {}\n")
        self.assertTrue(changed)
        self.assertEqual(updated, new)

    def test_older_and_conflicting_rejected(self):
        for src in (fixture("261031.1.2"), fixture(secret="C"*64),
                    fixture("261220.1.2", "PrimeUpdate60_TEST")):
            with self.assertRaises(ValueError):
                plan(fixture(), src)

    def test_invalid_or_duplicate_fields(self):
        for src in (fixture("not-a-version"), fixture(secret='bad"; injected'),
                    fixture() + 'gameVersion = "261220.1.2"\n'):
            with self.assertRaises(ValueError):
                config(src)

    def test_freshness_and_exact_version(self):
        now = datetime(2026, 12, 17, tzinfo=timezone.utc)
        h = {"online": True, "authenticated": True, "game_build": "261208.8323.537086"}
        s = {"StatsStale": False, "StatsFetchedAt": now.isoformat(),
             "Skills": [{"Playlist": p, "MMR": 80.0} for p in (10, 11, 13)]}
        self.assertTrue(fresh(h, s, h["game_build"], now))
        self.assertFalse(fresh(h, s, "261220.1.2", now))
        self.assertFalse(fresh(h, dict(s, StatsStale=True), h["game_build"], now))
        self.assertFalse(fresh(h, dict(s, Skills=s["Skills"][:2]), h["game_build"], now))
        self.assertFalse(fresh(dict(h, authenticated=None), s, h["game_build"], now))

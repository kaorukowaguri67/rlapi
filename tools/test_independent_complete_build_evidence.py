import unittest
from independent_complete_build_evidence import parse

class EvidenceTests(unittest.TestCase):
    def test_latest_complete_build(self):
        old = "2026-12-14T00:00:00\tsteam=1\tbuild_id=261208.8323.537086\tgameVersion=261208.8323.537086\tfeatureSet=PrimeUpdate61\tbuildSecret=" + "a"*64
        new = "2026-12-17T00:00:00\tsteam=2\tbuild_id=261215.33795.537503\tgameVersion=261215.33795.537503\tfeatureSet=PrimeUpdate61\tbuildSecret=" + "b"*64
        result = parse(old + "\n" + new)
        self.assertEqual(result["game_version"], "261215.33795.537503")
        self.assertNotIn("build_secret", result)
        self.assertTrue(result["build_secret_present"])
        self.assertEqual(result["promotion"], "report_only")

    def test_conflicting_latest_rejected(self):
        prefix = "2026-12-17T00:00:00\tsteam=2\tbuild_id=261215.33795.537503\tgameVersion=261215.33795.537503\tfeatureSet=PrimeUpdate61\tbuildSecret="
        with self.assertRaises(ValueError):
            parse(prefix + "a"*64 + "\n" + prefix + "b"*64)

    def test_incomplete_rejected(self):
        with self.assertRaises(ValueError):
            parse("2026-12-17T00:00:00\tgameVersion=261215.33795.537503\tfeatureSet=PrimeUpdate61")

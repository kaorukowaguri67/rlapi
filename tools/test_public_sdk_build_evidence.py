import unittest
from datetime import date
from public_sdk_build_evidence import parse, compare_deployed

class SDKBuildEvidenceTests(unittest.TestCase):
    def test_current_build(self):
        x = parse("# Psyonix Build ID: 261215.33795.537503", date(2026, 12, 18))
        self.assertTrue(x["recent_build_date"])
        self.assertFalse(x["current_build_verified"])
        self.assertEqual(x["psynet_build_id"], "261215.33795.537503")
        self.assertIsNone(x["feature_set"])
    def test_old_build_not_fresh(self):
        x = parse("# Psyonix Build ID: 261013.63066.530866", date(2026, 12, 18))
        self.assertFalse(x["recent_build_date"])
        self.assertEqual(x["promotion"], "report_only")
    def test_conflicting_builds_rejected(self):
        with self.assertRaises(ValueError):
            parse("# Psyonix Build ID: 261013.63066.530866\n# Psyonix Build ID: 261215.33795.537503", date(2026, 12, 18))
    def test_missing_build_rejected(self):
        with self.assertRaises(ValueError):
            parse("No build identifier", date(2026, 12, 18))

class DeployedComparisonTests(unittest.TestCase):
    def test_sdk_older_than_deployed(self):
        x = compare_deployed(parse("# Psyonix Build ID: 261208.8323.537086", date(2026, 12, 18)), {"game_build":"261215.33795.537503", "authenticated":True})
        self.assertTrue(x["older_than_deployed_build"])
        self.assertFalse(x["current_build_verified"])
    def test_matching_authenticated_build(self):
        x = compare_deployed(parse("# Psyonix Build ID: 261215.33795.537503", date(2026, 12, 18)), {"game_build":"261215.33795.537503", "authenticated":True})
        self.assertTrue(x["current_build_verified"])
    def test_matching_unauthenticated_not_verified(self):
        x = compare_deployed(parse("# Psyonix Build ID: 261215.33795.537503", date(2026, 12, 18)), {"game_build":"261215.33795.537503", "authenticated":False})
        self.assertFalse(x["current_build_verified"])

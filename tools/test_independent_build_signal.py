import unittest
from independent_build_signal import observe

HTML = '<table><tr><th>Branch</th><th>Build ID</th></tr><tr><td>public</td><td>27407482</td></tr></table>'

class BuildSignalTests(unittest.TestCase):
    def test_authenticated_deployment(self):
        x = observe(HTML, {"game_build":"261215.33795.537503","authenticated":True})
        self.assertEqual(x["steam_public_build_id"], "27407482")
        self.assertEqual(x["deployed_psynet_build_id"], "261215.33795.537503")
        self.assertFalse(x["needs_compatibility_investigation"])
        self.assertIsNone(x["steam_build_equals_psynet_build"])
        self.assertEqual(x["promotion"], "report_only")

    def test_authentication_failure(self):
        x = observe(HTML, {"game_build":"261215.33795.537503","authenticated":False})
        self.assertTrue(x["needs_compatibility_investigation"])

    def test_invalid_internal_build_rejected(self):
        x = observe(HTML, {"game_build":"27407482","authenticated":True})
        self.assertIsNone(x["deployed_psynet_build_id"])
        self.assertIsNone(x["feature_set"])
        self.assertIsNone(x["compatibility_secret"])

    def test_ambiguous_steam_fails_closed(self):
        with self.assertRaises(ValueError):
            observe(HTML.replace("</table>", "<tr><td>public</td><td>27407483</td></tr></table>"), {})

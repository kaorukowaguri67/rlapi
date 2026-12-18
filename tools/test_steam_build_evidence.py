import unittest
from steam_build_evidence import parse

class SteamEvidenceTests(unittest.TestCase):
    def test_public_build_is_not_psynet_build(self):
        result = parse("<table><tr><td>public</td><td>27407482</td></tr></table>")
        self.assertEqual(result["steam_public_build_id"], "27407482")
        self.assertIsNone(result["psynet_build_id"])
        self.assertEqual(result["promotion"], "report_only")

    def test_ambiguous_build_fails_closed(self):
        with self.assertRaises(ValueError):
            parse("<p>public 27407482</p><p>public 27406836</p>")

    def test_missing_build_fails_closed(self):
        with self.assertRaises(ValueError):
            parse("<p>Patch notes 2.80</p>")

if __name__ == "__main__":
    unittest.main()

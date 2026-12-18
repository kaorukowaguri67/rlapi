import unittest
from steam_build_evidence import parse

def fixture(build="27407482"):
    return ('<table><tr><th>Branch</th><th>Build ID</th><th>Updated</th></tr>'
            f'<tr><td>public</td><td>{build}</td><td>18 Dec</td></tr></table>')

class SteamEvidenceTests(unittest.TestCase):
    def test_public_branch(self):
        result = parse(fixture())
        self.assertEqual(result["steam_public_build_id"], "27407482")
        self.assertIsNone(result["psynet_build_id"])
        self.assertEqual(result["promotion"], "report_only")
    def test_history_does_not_override_current(self):
        self.assertEqual(parse(fixture() + '<table><tr><td>public</td><td>27406836</td></tr></table>')["steam_public_build_id"], "27407482")
    def test_missing_build_fails_closed(self):
        with self.assertRaises(ValueError):
            parse("<p>Patch notes 2.80</p>")
    def test_ambiguous_public_branch_fails_closed(self):
        with self.assertRaises(ValueError):
            parse(fixture() + fixture("27406836"))
    def test_unlabeled_build_fails_closed(self):
        with self.assertRaises(ValueError):
            parse("<table><tr><td>public</td><td>27407482</td></tr></table>")

if __name__ == "__main__":
    unittest.main()

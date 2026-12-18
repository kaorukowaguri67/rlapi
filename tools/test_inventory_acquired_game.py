import tempfile
import unittest
from pathlib import Path

from inventory_acquired_game import inventory

class InventoryTests(unittest.TestCase):
    def test_empty_installation_has_no_claimed_build(self):
        with tempfile.TemporaryDirectory() as d:
            report=inventory(d)
            self.assertEqual(report["candidate_count"],0)
            self.assertFalse(report["validated_with_psynet"])
            self.assertFalse(report["production_promotion"])

    def test_unlabelled_binary_is_not_build_evidence(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d)/"Game.exe").write_bytes(b"not a real build" * 100)
            self.assertEqual(inventory(d)["candidate_count"],0)

    def test_rejects_symlinked_files(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d)/"target.exe").write_bytes(b"content")
            (Path(d)/"alias.exe").symlink_to("target.exe")
            with self.assertRaisesRegex(ValueError,"nonregular"):
                inventory(d)

    def test_labelled_candidate_is_never_promoted(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d)/"Game.ini").write_bytes(
                b"gameVersion=261218.12345.12345\nfeatureSet=RocketLeague\nbuildSecret=abcdefghijklmnop12345678\n")
            report=inventory(d)
            self.assertEqual(report["candidate_count"],1)
            self.assertFalse(report["production_promotion"])
            self.assertNotIn("abcdefghijklmnop",str(report))

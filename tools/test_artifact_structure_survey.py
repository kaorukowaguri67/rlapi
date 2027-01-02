import tempfile
import unittest
from pathlib import Path
import struct
from artifact_structure_survey import binary_type, survey

class SurveyTests(unittest.TestCase):
    def test_pe_x64(self):
        blob = bytearray(128)
        blob[:2] = b"MZ"
        struct.pack_into("<I", blob, 0x3c, 64)
        blob[64:68] = b"PE\\x00\\x00"
        struct.pack_into("<H", blob, 68, 0x8664)
        self.assertEqual(binary_type(blob), {"format":"PE","machine":"x86_64"})
    def test_inventory(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "game.json").write_text("{}")
            result = survey(tmp)
            self.assertEqual(result["files_seen"], 1)
            self.assertEqual(result["metadata_paths"], ["game.json"])
            self.assertFalse(result["build_verified"])
    def test_reject_symlink(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "link").symlink_to("missing")
            with self.assertRaises(ValueError):
                survey(tmp)

if __name__ == "__main__":
    unittest.main()

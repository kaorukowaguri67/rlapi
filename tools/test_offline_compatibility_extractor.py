import unittest
from offline_compatibility_extractor import extract

VERSION = "261215.33795.537503"
SECRET = "0123456789abcdef0123456789abcdef"
TRIPLE = f'gameVersion="{VERSION}"\nfeatureSet="PrimeUpdate61"\nbuildSecret="{SECRET}"'

class OfflineExtractorTests(unittest.TestCase):
    def test_ascii_triple(self):
        result = extract(TRIPLE.encode())
        self.assertEqual(result["game_version"], VERSION)
        self.assertEqual(result["feature_set"], "PrimeUpdate61")
        self.assertNotIn(SECRET, str(result))
        self.assertFalse(result["validated_with_psynet"])
    def test_utf16le_triple(self):
        result = extract(TRIPLE.encode("utf-16le"))
        self.assertEqual(result["game_version"], VERSION)
    def test_reject_partial(self):
        with self.assertRaises(ValueError):
            extract(f'gameVersion="{VERSION}"\nfeatureSet="PrimeUpdate61"'.encode())
    def test_reject_conflicting(self):
        with self.assertRaises(ValueError):
            extract((TRIPLE+"\n"+TRIPLE.replace(SECRET, "a"*32)).encode())
    def test_reject_unlabelled(self):
        with self.assertRaises(ValueError):
            extract(f'{VERSION} PrimeUpdate61 {SECRET}'.encode())
    def test_reject_oversized(self):
        with self.assertRaises(ValueError):
            extract(b"a" * (32*1024*1024+1))

    def test_never_combine_separate_records(self):
        separated = (
            f'gameVersion="{VERSION}"\\nfeatureSet="PrimeUpdate61"'
            + "\\n\\n" + f'buildSecret="{SECRET}"'
        )
        with self.assertRaises(ValueError):
            extract(separated.encode())

    def test_reject_duplicate_field_in_one_record(self):
        duplicated = TRIPLE + '\\nfeatureSet="PrimeUpdate62"'
        with self.assertRaises(ValueError):
            extract(duplicated.encode())

    def test_reject_long_unstructured_blob(self):
        separated = f'gameVersion="{VERSION}"' + ("x" * 3000) + f'featureSet="PrimeUpdate61"\\nbuildSecret="{SECRET}"'
        with self.assertRaises(ValueError):
            extract(separated.encode())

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

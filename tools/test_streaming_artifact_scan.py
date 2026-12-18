import hashlib
import pathlib
import tempfile
import unittest
from streaming_artifact_scan import scan_file, report_file, CHUNK_SIZE

V = "261215.33795.537503"
S = "0123456789abcdef0123456789abcdef"
TRIPLE = f'gameVersion="{V}"\nfeatureSet="PrimeUpdate61"\nbuildSecret="{S}"'.encode()

class StreamingScanTests(unittest.TestCase):
    def write(self, data):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        path = pathlib.Path(self.tmp.name) / "authorized.bin"
        path.write_bytes(data)
        return path
    def test_cross_chunk(self):
        path = self.write(b"\x00" * (CHUNK_SIZE - 20) + TRIPLE + b"\x00" * 100)
        self.assertEqual(scan_file(path)[0], V)
        report = report_file(path)
        self.assertNotIn(S, str(report))
        self.assertEqual(report['artifact_sha256'], hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(report['artifact_size_bytes'], path.stat().st_size)
    def test_utf16le(self):
        self.assertEqual(scan_file(self.write(TRIPLE.decode().encode("utf-16le")))[0], V)
    def test_no_candidate(self):
        with self.assertRaises(ValueError):
            scan_file(self.write(b"not an artifact"))
    def test_conflict(self):
        with self.assertRaises(ValueError):
            scan_file(self.write(TRIPLE + b"\x00"*32 + TRIPLE.replace(S.encode(), b"a"*32)))
    def test_conflict_across_chunks(self):
        path = self.write(TRIPLE + b"\x00" * CHUNK_SIZE + TRIPLE.replace(S.encode(), b"a"*32))
        with self.assertRaises(ValueError):
            scan_file(path)
    def test_duplicate_field_is_rejected(self):
        path = self.write(TRIPLE + b'\nfeatureSet="PrimeUpdate62"')
        with self.assertRaises(ValueError):
            scan_file(path)

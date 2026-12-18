import unittest
import tempfile
import pathlib
from unittest.mock import patch
from offline_compatibility_extractor import extract, extract_candidate
from probe_authorized_artifact import require_probe_configuration, select_artifact_candidate, select_artifact_file

V = "261215.33795.537503"
S = "0123456789abcdef0123456789abcdef"
B = f'gameVersion="{V}"\nfeatureSet="PrimeUpdate61"\nbuildSecret="{S}"'.encode()

class BridgeTests(unittest.TestCase):
    def test_raw_candidate_only_in_memory(self):
        self.assertEqual(extract_candidate(B), (V, "PrimeUpdate61", S))
        self.assertNotIn(S, str(extract(B)))
    def test_same_build_allowed_for_isolated_validation(self):
        self.assertEqual(select_artifact_candidate(B, V)[0], V)
    def test_older_build_blocked(self):
        with self.assertRaises(ValueError):
            select_artifact_candidate(B, "261216.1.1")
    def test_requires_explicit_test_account(self):
        env = {"ENABLE_ISOLATED_PSYNET_PROBE": "true",
               "PROBE_EPIC_AUTH_TICKET": "test", "PROBE_EPIC_ACCOUNT_ID": "test",
               "PROBE_EPIC_ACCOUNT_NAME": "test"}
        with self.assertRaises(ValueError):
            require_probe_configuration(env)
        env["CONFIRM_DEDICATED_TEST_ACCOUNT"] = "true"
        require_probe_configuration(env)

    def test_large_artifact_uses_streaming_scanner(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "authorized.bin"
            path.write_bytes(B)
            with patch("probe_authorized_artifact.MAX_BYTES", 1):
                self.assertEqual(select_artifact_file(path, V), (V, "PrimeUpdate61", S))

    def test_large_artifact_rejects_stale_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "authorized.bin"
            path.write_bytes(B)
            with patch("probe_authorized_artifact.MAX_BYTES", 1):
                with self.assertRaisesRegex(ValueError, "older"):
                    select_artifact_file(path, "261216.1.1")

    def test_large_artifact_rejects_conflicts(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "authorized.bin"
            path.write_bytes(B + b"\\x00" * 32 + B.replace(S.encode(), b"a" * 32))
            with patch("probe_authorized_artifact.MAX_BYTES", 1):
                with self.assertRaises(ValueError):
                    select_artifact_file(path, V)

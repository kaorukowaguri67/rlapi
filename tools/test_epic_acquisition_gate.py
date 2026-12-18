import unittest
from unittest.mock import Mock
from epic_acquisition_gate import entitled_game, query_library

class EpicAcquisitionGateTests(unittest.TestCase):
    def test_entitled_rocket_league(self):
        self.assertEqual(entitled_game([{"app_name":"Sugar","app_title":"Rocket League"}])["entitled"], True)

    def test_rejects_wrong_game_or_missing_entitlement(self):
        for entries in ([], [{"app_name":"Sugar","app_title":"Unrelated Game"}],
                        [{"app_name":"Other","app_title":"Rocket League"}]):
            with self.assertRaises(ValueError):
                entitled_game(entries)

    def test_rejects_ambiguous_entitlement(self):
        entry={"app_name":"Sugar","app_title":"Rocket League"}
        with self.assertRaises(ValueError):
            entitled_game([entry,entry])

    def test_rejects_nonzero_launcher_status_without_leaking_stderr(self):
        runner=Mock(return_value=Mock(returncode=1,stdout=b"",stderr=b"secret"))
        with self.assertRaisesRegex(ValueError, "entitlement lookup failed") as err:
            query_library(runner)
        self.assertNotIn("secret",str(err.exception))

    def test_rejects_malformed_json(self):
        runner=Mock(return_value=Mock(returncode=0,stdout=b"not-json",stderr=b""))
        with self.assertRaises(ValueError):
            query_library(runner)

import unittest
from compatibility_candidate_gate import assess

def candidate(build):
    return {"game_version":build,"feature_set":"PrimeUpdate61","build_secret_present":True,"build_secret_sha256_prefix":"0123456789ab"}

class GateTests(unittest.TestCase):
    def test_same_build_does_not_prove_secret(self):
        x=assess(candidate("261215.33795.537503"),{"game_build":"261215.33795.537503","authenticated":True})
        self.assertEqual(x["status"],"same_build_unverified_configuration")
        self.assertFalse(x["safe_to_promote"])
    def test_newer_build_still_blocked(self):
        x=assess(candidate("261216.33795.537504"),{"game_build":"261215.33795.537503","authenticated":True})
        self.assertEqual(x["status"],"newer_candidate_requires_isolated_authentication")
        self.assertFalse(x["safe_to_promote"])
    def test_older_build_rejected(self):
        x=assess(candidate("261208.8323.537086"),{"game_build":"261215.33795.537503","authenticated":True})
        self.assertEqual(x["status"],"candidate_older_than_deployed")
    def test_unknown_deployed_build_blocked(self):
        x=assess(candidate("261215.33795.537503"),{"authenticated":False})
        self.assertEqual(x["status"],"deployed_build_unknown")
        self.assertFalse(x["safe_to_promote"])

import unittest
from run_isolated_candidate_probe import select_candidate

def row(version, feature, secret):
    return "2026-12-18T00:00:00\tbuild_id="+version+"\tgameVersion="+version+"\tfeatureSet="+feature+"\tbuildSecret="+secret

class SelectionTests(unittest.TestCase):
    def test_select_newest_complete(self):
        old=row("261208.8323.537086","PrimeUpdate61","a"*64)
        new=row("261215.33795.537503","PrimeUpdate61","b"*64)
        self.assertEqual(select_candidate(old+"\n"+new,"261208.8323.537086")[0],"261215.33795.537503")
    def test_reject_older(self):
        with self.assertRaises(ValueError):
            select_candidate(row("261208.8323.537086","PrimeUpdate61","a"*64),"261215.33795.537503")
    def test_reject_conflicts(self):
        a=row("261215.33795.537503","PrimeUpdate61","a"*64)
        b=row("261215.33795.537503","PrimeUpdate61","b"*64)
        with self.assertRaises(ValueError):
            select_candidate(a+"\n"+b,"261215.33795.537503")
    def test_reject_incomplete(self):
        with self.assertRaises(ValueError):
            select_candidate(row("261215.33795.537503","PrimeUpdate61",""),"261215.33795.537503")

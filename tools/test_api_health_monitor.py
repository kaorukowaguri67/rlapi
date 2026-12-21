import json
import unittest
from datetime import datetime, timedelta, timezone
from api_health_monitor import valid_live, verify, valid_rank, valid_board, verify_auxiliary

class ApiHealthMonitorTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026,12,17,tzinfo=timezone.utc)
        self.health = {"online":True,"authenticated":True}
        self.stats = {"StatsStale":False,"StatsFetchedAt":self.now.isoformat(),
                      "Skills":[{"Playlist":p,"MMR":80.0,"Tier":10,
                                 "Division":2,"MatchesPlayed":30} for p in (10,11,13)]}

    def test_live_validation(self):
        self.assertTrue(valid_live(self.health,self.stats,self.now))
        self.assertFalse(valid_live(self.health,dict(self.stats,StatsStale=True),self.now))
        self.stats["Skills"][0]["Tier"] = -1
        self.assertFalse(valid_live(self.health,self.stats,self.now))

    def test_live_rejects_invalid_mmr(self):
        for bad in (None, True, "1700", float("nan"), float("inf"), -1, 10001):
            with self.subTest(mmr=bad):
                stats = dict(self.stats, Skills=[dict(row) for row in self.stats["Skills"]])
                stats["Skills"][1]["MMR"] = bad
                self.assertFalse(valid_live(self.health, stats, self.now))
        self.assertTrue(valid_live(self.health, self.stats, self.now))

    def test_retries_and_busy(self):
        calls = []
        def fetch(url):
            calls.append(url)
            if len(calls)==1:
                return {"online":True,"authenticated":None,"busy":True}
            return self.health if url.endswith("/health") else self.stats
        waits = []
        self.assertTrue(verify(fetch,lambda _:self.now,waits.append))
        self.assertEqual(waits,[20])

    def test_failed_connection_is_bounded(self):
        waits = []
        self.assertFalse(verify(lambda _:{"online":True,"authenticated":False},
                                lambda _:self.now,waits.append))
        self.assertEqual(waits,[20,20,20])

    def board(self, playlist=11):
        return {"playlist":playlist,"stale":False,"fetched_at":self.now.isoformat(),
                "groups":[{"players":[{"position":1,"mmr":1700}]}]}

    def test_live_rank_command(self):
        valid = "1s: C I | 994 MMR | WS: -3 | 2s: GC II | 1599 MMR | WS: -4"
        self.assertTrue(valid_rank(valid))
        self.assertFalse(valid_rank(valid + " (cached; live update unavailable)"))
        self.assertFalse(valid_rank("Rank unavailable"))
        self.assertFalse(valid_rank("1s: C I | 994 MMR | WS: -3"))

    def test_rank_payload_integrity(self):
        valid = "1s: C I Div IV | 994 MMR | WS: +3 | 2s: GC II Div I | 1599 MMR | WS: -4"
        self.assertTrue(valid_rank(valid))
        self.assertTrue(valid_rank("1s: U | 0 MMR | WS: +0 | 2s: SSL | 2000 MMR | WS: +1"))
        for before, after in (("994", "-1"), ("1599", "10001"), ("Div IV", "Div V"),
                              ("C I Div IV", "Unknown"), ("+3", "bad"),
                              (" | 2s: ", " | 2s: 2s: "), ("-4", "-4 truncated")):
            with self.subTest(after=after):
                self.assertFalse(valid_rank(valid.replace(before, after)))

    def test_board_validation(self):
        self.assertTrue(valid_board(self.board(),11,self.now))
        self.assertFalse(valid_board(self.board(),10,self.now))
        self.assertFalse(valid_board(dict(self.board(),playlist=True),1,self.now))
        self.assertFalse(valid_board(dict(self.board(),stale=True),11,self.now))
        self.assertFalse(valid_board(self.board(),11,self.now+timedelta(minutes=4)))
        self.assertFalse(valid_board(dict(self.board(),groups=[]),11,self.now))
        self.assertFalse(valid_board(dict(self.board(),groups=[None]),11,self.now))
        self.assertFalse(valid_board(dict(self.board(),groups=[{"players":[{"position":1,"mmr":1700},{"position":1,"mmr":1600}]}]),11,self.now))
        self.assertFalse(valid_board(dict(self.board(),groups=[{"players":[{"position":0,"mmr":1700}]}]),11,self.now))

    def test_auxiliary_retries_only_failed_endpoints(self):
        calls, waits = [], []
        def fetch(url, limit):
            self.assertGreater(limit, 0)
            calls.append(url)
            if url.endswith("/get-rank"):
                return b"1s: C I | 994 MMR | WS: -3 | 2s: GC II | 1599 MMR | WS: -4"
            playlist = int(url.rsplit("=",1)[1])
            board = self.board(playlist)
            if playlist == 11 and calls.count(url) == 1:
                board["stale"] = True
            if playlist == 13:
                board["stale"] = True
            return json.dumps(board).encode("utf-8")
        self.assertEqual(verify_auxiliary(fetch,lambda _:self.now,waits.append),
                         {"rank command":True,"leaderboard 10":True,
                          "leaderboard 11":True,"leaderboard 13":False})
        self.assertEqual(waits,[35])
        self.assertEqual(len(calls),6)

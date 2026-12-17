import unittest
from datetime import datetime, timezone
from api_health_monitor import valid_live, verify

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

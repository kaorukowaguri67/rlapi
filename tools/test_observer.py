import unittest
from observer import valid_report, check


class Observer(unittest.TestCase):
    def test_freshness(self):
        report = dict(success=True,sampled_at=5000,collectors=[
            dict(name=n,last_attempt=4999,last_success=4999,status="ok") for n in ("mmr","rankings")])
        self.assertTrue(valid_report(report,5001))
        self.assertFalse(valid_report(report,6000))
        for at in [5001,4600,None]:
            report["collectors"][0].update(last_attempt=at,last_success=at)
            self.assertFalse(valid_report(report,5001))
        self.assertFalse(valid_report(dict(report,collectors=[]),5001))

    def test_outage(self):
        def down():
            raise TimeoutError("sensitive upstream message")
        self.assertFalse(check("simulated outage",down))

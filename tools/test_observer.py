import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from email.message import Message
from observer import valid_report, check, render, receipt_error_class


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

class ObserverRender(unittest.TestCase):
    @patch('observer.time.sleep')
    @patch('observer.request')
    def test_busy_recovers(self, request, sleep):
        request.side_effect = [dict(online=True, authenticated=None, busy=True),
                               dict(online=True, authenticated=True)]
        self.assertTrue(render())
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(2)

    @patch('observer.time.sleep')
    @patch('observer.request')
    def test_busy_is_bounded(self, request, sleep):
        request.return_value = dict(online=True, authenticated=None, busy=True)
        self.assertFalse(render())
        self.assertEqual(request.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    @patch('observer.time.sleep')
    @patch('observer.request')
    def test_real_failure_not_hidden(self, request, sleep):
        for data in [dict(online=True, authenticated=False), dict(online=False, authenticated=True),
                     dict(online=True, authenticated=None), dict(online=True, authenticated=False, busy=True)]:
            request.reset_mock()
            request.return_value = data
            self.assertFalse(render())
            request.assert_called_once()
        sleep.assert_not_called()


class ReceiptClassification(unittest.TestCase):
    def test_json_response_class(self):
        headers = Message()
        headers["Content-Type"] = "application/json; charset=utf-8"
        error = HTTPError("https://example.invalid/internal/backup-receipt", 403, "Forbidden", headers, None)
        self.assertEqual(receipt_error_class(error), "unmarked-json")
        headers["X-RLAPI-Receipt"] = "v1"
        self.assertEqual(receipt_error_class(error), "receipt-route-marked")
        headers["cf-mitigated"] = "challenge"
        self.assertEqual(receipt_error_class(error), "challenge-marked")

    def test_edge_response_class(self):
        for content_type in ("text/html", "text/plain", ""):
            with self.subTest(content_type=content_type):
                headers = Message()
                if content_type:
                    headers["Content-Type"] = content_type
                error = HTTPError("https://example.invalid/internal/backup-receipt", 403, "Forbidden", headers, None)
                self.assertEqual(receipt_error_class(error), "unmarked-other")

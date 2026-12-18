import json
import tempfile
import unittest
from pathlib import Path
from independent_release_discovery import (NEWS, STEAM, article_urls, parse_article,
    steam_releases, discover, explicit_build, public_get)

ARTICLE="https://www.rocketleague.com/news/rocket-league-s25-patch-notes-v280"
HTML='<a href="/news/rocket-league-s25-patch-notes-v280">Rocket League S25 Patch Notes v2.80</a><a href="https://evil.example/news/rocket-league-patch-notes-v999">untrusted</a>'
PATCH="<h1>Rocket League S25 Patch Notes v2.80</h1><p>Version: Rocket League 2.80</p>"
CONFIG='gameVersion = "261215.33795.537503"\nfeatureSet = "PrimeUpdate1_Test"\nbuildSecret = "syntheticfixturevalue"\n'

def steam(title):
    return json.dumps({"appnews":{"appid":252950,"newsitems":[
        {"feedname":"steam_community_announcements","title":title},
        {"feedname":"third_party","title":"Rocket League Patch Notes v9.99"}]}})
class DiscoveryTests(unittest.TestCase):
    def test_no_external_article_urls(self):
        self.assertEqual(article_urls(HTML),[ARTICLE])
        with self.assertRaises(ValueError):
            public_get("https://www.rocketleague.com.evil.example/news/rocket-league-patch-notes-v280")
    def test_patch_is_not_build(self):
        result=parse_article(PATCH,ARTICLE)
        self.assertEqual(result["version"],"2.80")
        self.assertIsNone(result["game_build"])
    def test_explicit_build_only(self):
        self.assertEqual(explicit_build("Game build ID: 261215.33795.537503"),"261215.33795.537503")
        self.assertIsNone(explicit_build("261215.33795.537503"))
        self.assertIsNone(explicit_build("Game build ID: 261215.33795.537503; client build: 261216.33795.537504"))
        self.assertIsNone(explicit_build("Game build ID: 269999.33795.537503"))
    def test_steam_only_official_announcements(self):
        self.assertEqual(steam_releases(steam("Rocket League Patch Notes v2.80"))[0]["version"],"2.80")
    def test_production_report_never_promotes(self):
        data={NEWS:HTML,ARTICLE:PATCH,STEAM:steam("Rocket League S25 Patch Notes v2.80")}
        with tempfile.TemporaryDirectory() as d:
            file=Path(d)/"psynet.go"
            file.write_text(CONFIG)
            result=discover(data.__getitem__,lambda _:{"game_build":"261215.33795.537503","authenticated":True},file)
            self.assertTrue(result["sources_agree"])
            self.assertFalse(result["compatibility_metadata_complete"])
            self.assertEqual(result["promotion"],"report_only")
            self.assertIsNone(result["explicit_official_game_build"])
            self.assertNotIn("syntheticfixturevalue",json.dumps(result))
    def test_no_source_is_not_success(self):
        with self.assertRaises(ValueError):
            discover(lambda _:None)
    def test_steam_fallback_disagreement(self):
        data={NEWS:HTML,ARTICLE:PATCH,STEAM:steam("Rocket League Patch Notes v2.81")}
        with tempfile.TemporaryDirectory() as d:
            file=Path(d)/"psynet.go"
            file.write_text(CONFIG)
            result=discover(data.__getitem__,lambda _: {},file)
            self.assertEqual(result["latest_public_patch"],"2.81")
            self.assertFalse(result["sources_agree"])
            self.assertIsNone(result["explicit_official_game_build"])

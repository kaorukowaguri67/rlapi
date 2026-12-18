import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from sdk_rollback import rollback

BASE = 'gameVersion = "261208.8323.537086"\nfeatureSet = "PrimeUpdate1_Test"\nbuildSecret = "fakefixturebuildsecret"\n'
BUILD = "261215.33795.537503"
CANDIDATE = BASE.replace("261208.8323.537086", BUILD)

class RollbackTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = os.getcwd()
        os.chdir(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(os.chdir, self.old)
        self.git("init", "-q", "-b", "master")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        Path("psynet.go").write_text(BASE)
        self.git("add", "psynet.go")
        self.git("commit", "-qm", "previous")
        Path("psynet.go").write_text(CANDIDATE)
        self.git("add", "psynet.go")
        self.git("commit", "-qm", "candidate")
        self.candidate = self.git("rev-parse", "HEAD")
        self.git("update-ref", "refs/remotes/origin/master", self.candidate)

    def git(self, *args):
        return subprocess.check_output(["git", *args], text=True).strip()

    def test_exact_candidate_reverted(self):
        rollback(self.candidate, BUILD)
        self.assertEqual(Path("psynet.go").read_text(), BASE)
        self.assertEqual(self.git("log", "-1", "--format=%s"), "Rollback failed SDK build "+BUILD)

    def test_concurrent_master_change_refused(self):
        self.git("update-ref", "refs/remotes/origin/master", "HEAD^")
        with self.assertRaises(ValueError):
            rollback(self.candidate, BUILD)
        self.assertEqual(Path("psynet.go").read_text(), CANDIDATE)

    def test_unrelated_changes_refused(self):
        Path("unrelated").write_text("owner work")
        self.git("add", "unrelated")
        self.git("commit", "-qm", "owner change")
        head = self.git("rev-parse", "HEAD")
        self.git("update-ref", "refs/remotes/origin/master", head)
        with self.assertRaises(ValueError):
            rollback(head, BUILD)
        self.assertEqual(Path("unrelated").read_text(), "owner work")

    def test_wrong_build_refused(self):
        with self.assertRaises(ValueError):
            rollback(self.candidate, "261216.33795.537503")
        self.assertEqual(self.git("rev-parse", "HEAD"), self.candidate)

"""Ephemeral GPG recipient and SQLite fixtures only."""
import hashlib
import io
import os
import zipfile
from contextlib import redirect_stderr
import verify_d1_artifact as artifact
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from d1_backup import seal, verify, preflight

SQL = """CREATE TABLE mmr_history(id INTEGER PRIMARY KEY,playlist_id,observed_at,mmr);
INSERT INTO mmr_history VALUES(1,11,100,1400),(2,11,101,1500),(3,11,102,1600);
CREATE TABLE rank_peaks(id);
CREATE TABLE ranking_daily_snapshot(id);
CREATE TABLE collector_health(id);"""
EXPECTED = [dict(playlist_id=11,n=2,first_at=100,last_at=101,peak=1500,total=2900,high=2)]


class Backup(unittest.TestCase):
    def test_preflight_rejects_missing_configuration_and_recipient(self):
        with tempfile.TemporaryDirectory() as directory:
            valid = dict(CLOUDFLARE_ACCOUNT_ID="a" * 32,
                         D1_DATABASE_ID="b" * 36,
                         D1_EXPORT_TOKEN="fixture",
                         BACKUP_PUBLIC_KEY_FILE=str(Path(directory) / "recipient.asc"))
            with patch.dict(os.environ, valid, clear=True):
                with self.assertRaises(ValueError):
                    preflight()
                Path(valid["BACKUP_PUBLIC_KEY_FILE"]).write_text("fixture")
                with self.assertRaises(ValueError):
                    preflight()
                subprocess.run(
                    ["gpg", "--batch", "--pinentry-mode", "loopback",
                     "--passphrase", "", "--quick-generate-key",
                     "Preflight Fixture <preflight@example.invalid>",
                     "rsa2048", "encr", "1d"],
                    check=True, capture_output=True,
                    env={**os.environ, "GNUPGHOME": directory},
                )
                with open(valid["BACKUP_PUBLIC_KEY_FILE"], "wb") as recipient:
                    subprocess.run(
                        ["gpg", "--batch", "--armor", "--export",
                         "preflight@example.invalid"],
                        check=True, stdout=recipient, stderr=subprocess.PIPE,
                        env={**os.environ, "GNUPGHOME": directory},
                    )
                preflight()
                for key in valid:
                    with self.subTest(missing=key), patch.dict(os.environ, {key: ""}):
                        with self.assertRaises(ValueError):
                            preflight()

    def test_preflight_rejects_expired_and_revoked_encryption_keys(self):
        with tempfile.TemporaryDirectory() as directory:
            recipient = Path(directory) / "recipient.asc"
            recipient.write_text("mock key")
            env = dict(CLOUDFLARE_ACCOUNT_ID="a" * 32,
                       D1_DATABASE_ID="b" * 36,
                       D1_EXPORT_TOKEN="fixture",
                       BACKUP_PUBLIC_KEY_FILE=str(recipient))
            def record(kind, validity, expiry, caps):
                fields = [""] * 12
                fields[0], fields[1], fields[6], fields[11] = kind, validity, str(expiry), caps
                return ":".join(fields)
            now = int(__import__("time").time())
            cases = [
                ("expired primary", [record("pub", "e", now - 1, "e")]),
                ("revoked primary with active subkey", [
                    record("pub", "r", "", "sc"),
                    record("sub", "", now + 86400, "e")]),
                ("expired encryption subkey", [
                    record("pub", "", now + 86400, "sc"),
                    record("sub", "e", now - 1, "e")]),
                ("signing-only key", [record("pub", "", now + 86400, "sc")]),
            ]
            with patch.dict(os.environ, env, clear=True):
                for name, records in cases:
                    with self.subTest(name=name), patch("d1_backup.subprocess.run") as run:
                        run.return_value.stdout = "\n".join(records)
                        with self.assertRaises(ValueError):
                            preflight()
                with patch("d1_backup.subprocess.run") as run:
                    run.return_value.stdout = "\n".join([
                        record("pub", "", now + 86400, "sc"),
                        record("sub", "", now + 86400, "e")])
                    preflight()

    def test_download_error_is_private(self):
        error = subprocess.CalledProcessError(1, "https://fixture.invalid/?sig=private")
        with patch("verify_d1_artifact.subprocess.run", side_effect=error) as run, redirect_stderr(io.StringIO()) as log:
            self.assertEqual(artifact.main(["42"]), 1)
            self.assertEqual(run.call_args.kwargs["stderr"], subprocess.DEVNULL)
            self.assertNotIn("private", log.getvalue())

    def test_artifact_checks_both_digests(self):
        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder) / "backup.zip"
            with zipfile.ZipFile(archive, "w") as z:
                z.writestr("history.sha256", "0"*64 + "  history.sql.gpg")
                z.writestr("history.sql.gpg", "changed")
            with self.assertRaisesRegex(ValueError, "archive digest"):
                artifact.unpack(archive, "invalid", Path(folder) / "unused")
            digest = "sha256:" + hashlib.sha256(archive.read_bytes()).hexdigest()
            with self.assertRaisesRegex(ValueError, "ciphertext checksum"):
                artifact.unpack(archive, digest, Path(folder) / "sealed")

    def test_restore(self):
        def run(*args):
            subprocess.run(args, check=True, capture_output=True)
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ,
                GNUPGHOME=directory, BACKUP_PUBLIC_KEY_FILE="recipient.asc"):
            cwd = os.getcwd()
            mask = os.umask(0o077)
            try:
                os.chdir(directory)
                source = Path("synthetic.sql")
                source.write_text(SQL)
                verify(source, EXPECTED)
                run("gpg","--batch","--pinentry-mode","loopback","--passphrase","",
                    "--quick-generate-key","Fixture <test@example.invalid>","rsa2048","encr","1d")
                run("gpg","--armor","--output","recipient.asc","--export","test@example.invalid")
                seal(source)
                run("sha256sum","-c","history.sha256")
                archive = Path("fixture.zip")
                with zipfile.ZipFile(archive, "w") as z:
                    z.write("history.sql.gpg")
                    z.write("history.sha256")
                digest = "sha256:" + hashlib.sha256(archive.read_bytes()).hexdigest()
                artifact.unpack(archive, digest, Path("checked.gpg"))
                artifact.restore(Path("checked.gpg"), Path("copy.sql"))
                verify(Path("copy.sql"), EXPECTED)
                self.assertEqual(source.read_bytes(),Path("copy.sql").read_bytes())
                sealed = Path("history.sql.gpg")
                self.assertFalse(sealed.stat().st_mode & 0o077)
                with sealed.open("ab") as f:
                    f.write(b"x")
                with self.assertRaises(subprocess.CalledProcessError):
                    run("sha256sum","-c","history.sha256")
                source.write_text(SQL.replace("1400","1399"))
                with self.assertRaises(ValueError):
                    verify(source,EXPECTED)
            finally:
                os.chdir(cwd)
                os.umask(mask)


if __name__ == "__main__":
    unittest.main()

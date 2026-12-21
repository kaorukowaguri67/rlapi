"""Check a GitHub backup without printing redirects or passing URLs to a shell."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

from d1_backup import verify


def github(endpoint, output):
    # gh can include a signed storage URL in stderr after a failed redirect.
    subprocess.run(["gh", "api", "--hostname", "github.com", endpoint],
                   stdout=output, stderr=subprocess.DEVNULL, check=True, timeout=180)


def unpack(archive, digest, sealed):
    with archive.open("rb") as stream:
        if "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError("archive digest")
        stream.seek(0)
        with zipfile.ZipFile(stream) as z:
            if sorted(z.namelist()) != ["history.sha256", "history.sql.gpg"]:
                raise ValueError("unexpected archive contents")
            if z.getinfo("history.sha256").file_size > 128:
                raise ValueError("invalid checksum size")
            with z.open("history.sql.gpg") as src, sealed.open("xb") as dst:
                shutil.copyfileobj(src, dst)
            with sealed.open("rb") as data:
                actual = hashlib.file_digest(data, "sha256").hexdigest()
            if z.read("history.sha256").strip() != (actual + "  history.sql.gpg").encode():
                raise ValueError("ciphertext checksum")


def restore(sealed, sql):
    # Only run locally on an authorized recipient machine. No key import.
    subprocess.run(["gpg", "--batch", "--no-auto-key-retrieve", "--output", str(sql),
                    "--decrypt", str(sealed)], stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, check=True, timeout=300)
    verify(sql)


def main(args):
    stage = "arguments"
    try:
        decrypt = args[-1:] == ["--restore"]
        if decrypt:
            args = args[:-1]
        if len(args) not in (1, 3) or not re.fullmatch(r"[1-9][0-9]{0,19}", args[0]):
            raise ValueError()
        if len(args) == 3 and args[1] != "--zip":
            raise ValueError()
        base = "repos/kaorukowaguri67/rlapi/actions/artifacts/" + args[0]
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive, sealed = root / "artifact.zip", root / "history.sql.gpg"
            stage = "GitHub metadata"
            with tempfile.TemporaryFile() as meta:
                github(base, meta)
                meta.seek(0)
                record = json.load(meta)
            if (record["id"] != int(args[0]) or record["expired"] is not False
                    or not re.fullmatch(r"d1-[0-9]+-[0-9]+", record["name"])):
                raise ValueError()
            stage = "download"
            if len(args) == 3:
                archive = Path(args[2])
            else:
                with archive.open("xb") as output:
                    github(base + "/zip", output)
            stage = "integrity"
            unpack(archive, record["digest"], sealed)
            print("Archive and encrypted payload checksums verified")
            if decrypt:
                stage = "recipient decryption or isolated restore"
                restore(sealed, root / "restore.sql")
                print("Isolated restore verified")
        return 0
    except Exception:
        print("Artifact verification failed at " + stage, file=sys.stderr)
        return 1


if __name__ == "__main__":
    os.umask(0o077)
    sys.exit(main(sys.argv[1:]))

"""Guarded rollback of a single verified SDK-only candidate, without force push."""
import re
import subprocess
import sys
from pathlib import Path
from upstream_version import SHA, PATTERNS, config

def git(*args):
    return subprocess.check_output(["git", *args], text=True, stderr=subprocess.DEVNULL).strip()

def rollback(expected, build):
    if not re.fullmatch(SHA, expected) or not re.fullmatch(PATTERNS[0], build):
        raise ValueError("invalid rollback target")
    if git("status", "--porcelain"):
        raise ValueError("working tree changed")
    if git("rev-parse", "HEAD") != expected or git("rev-parse", "origin/master") != expected:
        raise ValueError("candidate no longer exact repository head")
    parents = git("rev-list", "--parents", "-n", "1", expected).split()
    if len(parents) != 2 or git("diff-tree", "--no-commit-id", "--name-only", "-r", expected) != "psynet.go":
        raise ValueError("not a single SDK-only commit")
    if config(Path("psynet.go").read_text(encoding="utf-8"))[0] != build:
        raise ValueError("candidate build mismatch")
    git("revert", "--no-commit", expected)
    if git("diff", "--cached", "--name-only") != "psynet.go":
        raise ValueError("unexpected rollback contents")
    git("commit", "-m", "Rollback failed SDK build " + build)

if __name__ == "__main__":
    try:
        rollback(*sys.argv[1:])
        print("Exact SDK rollback prepared")
    except Exception as exc:
        print("Rollback refused or failed:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

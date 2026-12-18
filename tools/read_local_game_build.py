"""Print the game version from a local Rocket League startup log."""
import argparse
from datetime import datetime
from pathlib import Path
import re

BUILD_LINE = re.compile(
    r"^\s*(?:\[\d+(?:\.\d+)?\]\s*)?Log:\s+GPsyonixBuildID\s+"
    r"([0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10})\s*$"
)
MAX_BYTES = 4 * 1024 * 1024


def read_build(path):
    with path.open("rb") as log:
        startup = log.read(MAX_BYTES)
    encoding = "utf-16" if startup.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    builds = set()
    for line in startup.decode(encoding, errors="replace").splitlines():
        match = BUILD_LINE.fullmatch(line)
        if match is None:
            continue
        build = match[1]
        datetime.strptime(build.split(".")[0], "%y%m%d")
        builds.add(build)
    if len(builds) != 1:
        raise ValueError("Expected one distinct GPsyonixBuildID in the startup log")
    return builds.pop()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path, help="Path to Launch.log")
    args = parser.parse_args()
    try:
        print(read_build(args.log))
    except OSError:
        parser.exit(1, "Could not read the startup log.\n")
    except ValueError:
        parser.exit(1, "Could not identify a unique, valid game build.\n")


if __name__ == "__main__":
    main()

"""Read-only Steam publication evidence; Steam IDs are NOT PsyNet build IDs."""
import json
import re
import sys
from html.parser import HTMLParser
from urllib.request import Request, urlopen

URL = "https://steamraw.com/app/252950/"
BUILD = re.compile(r"^[0-9]{6,10}$")
MANIFEST = re.compile(r"^[0-9]{15,20}$")

class Text(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tokens = []
        self.hidden = 0
    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "template"):
            self.hidden += 1
    def handle_endtag(self, tag):
        if tag in ("script", "style", "template"):
            self.hidden = max(0, self.hidden - 1)
    def handle_data(self, data):
        if not self.hidden:
            self.tokens.extend(data.split())

def parse(raw):
    page = Text()
    page.feed(raw)
    tokens = page.tokens
    # Only accept the public branch's Build ID, not a historical change ID.
    candidates = []
    for i in range(len(tokens) - 1):
        if tokens[i].lower() == "public" and BUILD.fullmatch(tokens[i + 1]):
            candidates.append(tokens[i + 1])
    candidates = list(dict.fromkeys(candidates))
    if len(candidates) != 1:
        raise ValueError("ambiguous or unavailable Steam public build")
    return {"steam_app_id": 252950, "steam_public_build_id": candidates[0],
            "psynet_build_id": None, "feature_set": None,
            "compatibility_secret": None, "promotion": "report_only",
            "source": URL,
            "note": "Steam build ID is a publication signal, not a PsyNet build ID."}

def main():
    request = Request(URL, headers={"User-Agent": "rlapi-public-build-observer/1.0"})
    with urlopen(request, timeout=15) as response:
        if response.status != 200:
            raise ValueError("Steam source unavailable")
        raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("Steam source too large")
    result = parse(raw.decode("utf-8"))
    print(json.dumps(result, indent=2))
    return 0

if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print("Steam publication evidence unavailable:", type(exc).__name__, file=sys.stderr)
        sys.exit(1)

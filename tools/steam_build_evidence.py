"""Read-only Steam publication evidence; never interpret Steam IDs as PsyNet IDs."""
import json
import re
import sys
from html.parser import HTMLParser
from urllib.request import Request, urlopen

URL = "https://steamraw.com/app/252950/"
BUILD = re.compile(r"^[0-9]{6,10}$")

class Tables(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows, self.row, self.cell = [], None, None
        self.table = 0
        self.hidden = 0
    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "template"):
            self.hidden += 1
        if self.hidden:
            return
        if tag == "table":
            self.table += 1
        elif tag == "tr":
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.cell = []
    def handle_endtag(self, tag):
        if tag in ("script", "style", "template"):
            self.hidden = max(0, self.hidden - 1)
            return
        if self.hidden:
            return
        if tag in ("td", "th") and self.cell is not None:
            self.row.append(" ".join("".join(self.cell).split()))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.rows.append((self.table, self.row))
            self.row = None
        elif tag == "table":
            self.table += 1
    def handle_data(self, data):
        if self.cell is not None and not self.hidden:
            self.cell.append(data)

def parse(raw):
    tables = Tables()
    tables.feed(raw)
    # Restrict to the Branches table: its header explicitly declares
    # Branch and Build ID. Historical change tables must not be mistaken
    # for the current publication.
    candidates = []
    in_branches = False
    active_table = None
    for table_id, row in tables.rows:
        if table_id != active_table:
            in_branches = False
            active_table = table_id
        cells = [cell.lower() for cell in row]
        # Every table header ends the previous context. Only the canonical
        # Branch / Build ID ordering identifies the current-branches table.
        if "branch" in cells and "build id" in cells:
            branch_idx, build_idx = cells.index("branch"), cells.index("build id")
            in_branches = branch_idx < build_idx
            continue
        if in_branches and len(row) > max(branch_idx, build_idx):
            if cells[branch_idx] == "public" and BUILD.fullmatch(row[build_idx]):
                candidates.append(row[build_idx])
    if len(candidates) != 1:
        raise ValueError("current Steam public branch build unavailable or ambiguous")
    return {"steam_app_id":252950, "steam_public_build_id":candidates[0],
            "psynet_build_id":None, "feature_set":None,
            "compatibility_secret":None, "promotion":"report_only",
            "source":URL, "note":"Steam publication ID is not a PsyNet build ID."}

def main():
    req = Request(URL, headers={"User-Agent":"rlapi-public-build-observer/1.0"})
    with urlopen(req, timeout=15) as response:
        if response.status != 200:
            raise ValueError("Steam source unavailable")
        raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("Steam source too large")
    html = raw.decode("utf-8")
    try:
        result = parse(html)
    except ValueError:
        tables = Tables()
        tables.feed(html)
        headers = [row[:8] for _, row in tables.rows if any(cell.lower() in ("branch", "build id", "buildid") for cell in row)]
        branch_rows = []
        for table_id, row in tables.rows:
            if row and row[0].strip().lower() == "public":
                branch_rows.append({"table": table_id, "cell_lengths": [len(x) for x in row[:5]],
                                    "build_candidates": [x for x in row if BUILD.fullmatch(x)]})
        print(json.dumps({"diagnostic": "Steam source layout unrecognized", "http_status": 200,
                          "bytes": len(raw), "table_count": len(set(t for t, _ in tables.rows)),
                          "candidate_headers": headers[:5], "public_rows": branch_rows[:5]}, indent=2), file=sys.stderr)
        raise
    print(json.dumps(result, indent=2))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Steam publication evidence unavailable:",type(exc).__name__,file=sys.stderr)
        sys.exit(1)

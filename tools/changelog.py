"""Schreibt das Änderungsprotokoll fürs Paket fort: neueste Fassung zuerst, je Änderung eine Zeile.

python3 tools/changelog.py FASSUNG ALT.json PLOTTER.txt SAILSIM.txt > changelog.json
Die Textdateien enthalten die erste Zeile jedes neuen Commits, älteste zuerst (wie von GitHubs Vergleich).
"""

import json
import re
import sys
from pathlib import Path

KEEP = 100


def lines(path, prefix=""):
    # „(#29)“ sagt an Bord niemandem etwas
    found = [re.sub(r"\s*\(#\d+\)$", "", l.strip()) for l in Path(path).read_text().splitlines()]
    return [prefix + l for l in reversed(found) if l and not l.startswith("Merge ")]


def extend(old, version, changes):
    entry = {"version": version, "changes": changes or ["Neu gebaut, ohne sichtbare Änderung"]}
    return [entry, *[e for e in old if e["version"] != version]][:KEEP]


if __name__ == "__main__":
    version, old, plotter, sailsim = sys.argv[1:]
    log = extend(json.loads(Path(old).read_text()), version, lines(plotter) + lines(sailsim, "SailSim: "))
    json.dump(log, sys.stdout, ensure_ascii=False, indent=1)

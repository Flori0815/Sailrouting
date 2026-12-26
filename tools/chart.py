#!/usr/bin/env python3
"""Tiefenraster für den Router aus den Vektorkarten von freenauticalchart.net (CC0).

    pip install pillow numpy
    python tools/chart.py            lädt fnc-de.zip (70 MB) nach .cache/ und schreibt data/chart.bin.gz

Nur bei neuen Karten von Hand starten, der Server ist ein Hobbyprojekt. Die .S57-Dateien darin
sind OpenCPNs SENC-Format: Datensätze aus Typ (u16), Länge (u32) und Inhalt, Flächen fertig in
Dreiecke zerlegt, Koordinaten in m (Mercator) ab Kartenmitte.

Ein Byte je Zelle, Zeilen von Süd nach Nord:
    Bit 0-6  0 = gesperrt (Land, Bauwerk, Betreten verboten, Brücke zu niedrig)
             1..126 = geringste Tiefe (n-1)/2 m unter Kartennull; 1 heißt auch trockenfallend
             127 = keine Karte
    Bit 7    Befahren eingeschränkt (Naturschutz, meist zeitlich oder für bestimmte Fahrzeuge)
"""
import gzip
import json
import math
import struct
import sys
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
URL = "https://freenauticalchart.net/download/fnc-de.zip"
WEST, SOUTH, PER_LON, PER_LAT = 3.25, 53.0, 720, 1200  # Zellen je Grad: 0,05 sm hoch, rund 88 m breit
COLS, ROWS = int(11.25 * PER_LON), int(3.2 * PER_LAT)
RADIUS = 6378137.0
# Masttopp der Obrigado 16,65 m über der Wasserlinie (Dehler-Handbuch), dazu 1 m Antenne (geschätzt)
AIR_DRAFT = 17.65

# Objektklassen und Attribute nach IHO S-57, Nummern aus OpenCPN data/s57data
BRIDGE, DEPARE, DRGARE, FLODOC, HULKES, LNDARE, OBSTRN, OFSPLF, PONTON = 11, 42, 46, 57, 65, 71, 86, 87, 95
RESARE, SLCONS, UWTROC, UNSARE, WRECKS = 112, 122, 153, 154, 159
CATBRG, CATREA, DRVAL1, RESTRN, VALSOU, VERCLR, WATLEV = 9, 56, 87, 131, 179, 181, 187
OPENING = {"2", "3", "4", "5", "7", "8"}  # CATBRG: Brücken, die öffnen
BLOCKED, UNKNOWN = 0, 127


def mercator(lat):
    return math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * RADIUS


def pixels(xy, centre):
    """m ab Kartenmitte -> Pixel, Zeile 0 im Süden"""
    lon = np.degrees((xy[:, 0] + centre[0]) / RADIUS)
    lat = np.degrees(2 * np.arctan(np.exp((xy[:, 1] + centre[1]) / RADIUS)) - math.pi / 2)
    return np.stack([(lon - WEST) * PER_LON - 0.5, (lat - SOUTH) * PER_LAT - 0.5], 1)


def triangles(d, centre):
    count, trias = struct.unpack_from("<2I", d, 32)
    o = 44 + 4 * count
    for _ in range(trias):
        kind, n = struct.unpack_from("<BI", d, o)
        p = pixels(np.frombuffer(d, "<f4", 2 * n, o + 37).reshape(-1, 2).astype(float), centre)
        o += 37 + 8 * n
        if kind == 4:
            yield from (p[i : i + 3] for i in range(0, n - 2, 3))
        elif kind == 5:
            yield from (p[i : i + 3] for i in range(n - 2))
        elif kind == 6:
            yield from (p[[0, i, i + 1]] for i in range(1, n - 1))
        else:
            raise ValueError(f"Dreiecksart {kind}")


def features(b):
    """(Klasse, Attribute, Geometrien) einer Zelle; Geometrie: Punkt (1x2) oder Dreieck (3x2) in Pixeln"""
    o, now, centre, out = 0, None, None, []
    while o < len(b):
        t, n = struct.unpack_from("<HI", b, o)
        d, o = b[o + 6 : o + n], o + n
        if t == 100:
            v = struct.unpack("<8d", d)  # SW, NW, NO, SO als Breite, Länge
            centre = math.radians((v[1] + v[5]) / 2) * RADIUS, mercator((v[0] + v[4]) / 2)
        elif t == 64:
            now = (struct.unpack_from("<H", d)[0], {}, [])
            out.append(now)
        elif t == 65:
            a, v = struct.unpack_from("<HB", d)
            now[1][a] = d[3:].split(b"\0")[0].decode("latin1") if v == 4 else struct.unpack_from("<d" if v == 2 else "<I", d, 3)[0]
        elif t == 80:
            lat, lon = struct.unpack("<2d", d)
            now[2].append(np.array([[(lon - WEST) * PER_LON - 0.5, (lat - SOUTH) * PER_LAT - 0.5]]))
        elif t == 82:
            now[2].extend(triangles(d, centre))
    return out


def fill(mask, t):
    """Dreieck füllen, wo der Mittelpunkt der Zelle darin liegt. PIL nimmt jede berührte Zelle, und
    zwischen zwei Sperrzonen ginge so die schmale Rinne verloren."""
    if len(t) != 3:
        return
    x0, y0 = np.maximum(np.floor(t.min(0)).astype(int), 0)
    x1, y1 = np.minimum(np.ceil(t.max(0)).astype(int) + 1, (COLS, ROWS))
    if x1 <= x0 or y1 <= y0:
        return
    y, x = np.ogrid[y0:y1, x0:x1]
    sides = [(b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) for a, b in zip(t, np.roll(t, -1, 0))]
    mask[y0:y1, x0:x1] |= ((sides[0] >= 0) & (sides[1] >= 0) & (sides[2] >= 0)) | ((sides[0] <= 0) & (sides[1] <= 0) & (sides[2] <= 0))


def code(depth):
    return 1 + min(125, max(0, math.floor(2 * depth)))


def draw_all(cells):
    depth = Image.new("L", (COLS, ROWS), UNKNOWN)
    limited = Image.new("1", (COLS, ROWS), 0)
    closed = np.zeros((ROWS, COLS), bool)
    dredged = Image.new("1", (COLS, ROWS), 0)
    for name, objects in cells:
        pen = ImageDraw.Draw(depth)
        area = lambda draw, g, v: [draw.polygon([tuple(q) for q in t], fill=v) for t in g if len(t) == 3]
        for kinds, value in (
            ({DEPARE}, lambda a: code(a.get(DRVAL1, 0))),
            # Danach die Baggerrinnen: Sie sind oft schmaler als eine Zelle und sollen nicht abreißen
            ({DRGARE}, lambda a: code(a.get(DRVAL1, 0))),
            ({UNSARE, LNDARE, HULKES, PONTON, FLODOC, SLCONS}, lambda a: BLOCKED),
        ):
            for k, a, g in objects:
                if k in kinds:
                    area(pen, g, value(a))
                    if k == DRGARE:
                        area(ImageDraw.Draw(dredged), g, 1)
        for k, a, g in objects:
            if k in (OBSTRN, WRECKS, UWTROC):
                # Ohne Tiefenangabe gilt die Stelle als trockenfallend
                v = code(a.get(VALSOU, 0))
                for t in g:
                    if len(t) == 3:
                        area(pen, [t], v)
                        continue
                    x, y = (int(round(q)) for q in t[0])
                    for i in range(x - 1, x + 2):
                        for j in range(y - 1, y + 2):
                            if 0 <= i < COLS and 0 <= j < ROWS and depth.getpixel((i, j)) not in (BLOCKED, UNKNOWN):
                                pen.point((i, j), min(v, depth.getpixel((i, j))))
            elif k == OFSPLF:
                for t in g:
                    x, y = t.mean(0)
                    r, c = np.ogrid[:7, :7]
                    y, x = max(0, round(y) - 3), max(0, round(x) - 3)
                    spot = closed[y : y + 7, x : x + 7]
                    spot |= ((r - 3) ** 2 + (c - 3) ** 2 <= 9)[: spot.shape[0], : spot.shape[1]]
            elif k == BRIDGE and not OPENING & set(str(a.get(CATBRG, "")).split(",")) and a.get(VERCLR, 0) < AIR_DRAFT:
                area(pen, g, BLOCKED)
            elif k == RESARE:
                rule = str(a.get(RESTRN, "")).split(",")
                if "7" in rule or "14" in rule:
                    for t in g:
                        fill(closed, t)
                elif "8" in rule:
                    area(ImageDraw.Draw(limited), g, 1)
    out = np.array(depth)
    # Eine Baggerrinne durch eine Sperrzone bleibt offen, wo sie nur eine Zelle schmal ist
    p = np.pad(closed, 1, mode="edge")
    inside = closed & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
    out[np.where(np.array(dredged), inside, closed)] = BLOCKED
    return out | (np.array(limited).astype(np.uint8) << 7)


def main():
    archive = ROOT / ".cache/fnc-de.zip"
    if not archive.exists():
        archive.parent.mkdir(exist_ok=True)
        urllib.request.urlretrieve(URL, archive)
    with zipfile.ZipFile(archive) as z:
        names = sorted(n for n in z.namelist() if n.endswith(".S57"))
        names.sort(key=lambda n: n.rsplit("/", 1)[-1][2])  # Übersicht zuerst, Hafenplan zuletzt
        grid = draw_all((n, features(z.read(n))) for n in names)
        date = next(z.read(n).decode().split()[-1] for n in z.namelist() if n.endswith("Chartinfo.txt"))
    (ROOT / "data/chart.bin.gz").write_bytes(gzip.compress(grid.tobytes(), 9, mtime=0))
    info = {"west": WEST, "south": SOUTH, "perLon": PER_LON, "perLat": PER_LAT, "cols": COLS, "rows": ROWS, "date": date}
    (ROOT / "data/chart.json").write_text(json.dumps(info) + "\n")
    known = (grid & 127) != UNKNOWN
    print(f"{len(names)} Karten vom {date}, {known.mean():.0%} mit Karte, {((grid & 127) == 0).sum() / known.sum():.0%} davon gesperrt")


if __name__ == "__main__":
    sys.exit(main())

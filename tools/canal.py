#!/usr/bin/env python3
"""Mittellinie des Nord-Ostsee-Kanals für Router und Oberfläche: schreibt data/canal.json.

    python tools/canal.py            braucht .cache/fnc-de.zip, siehe chart.py

Die Linie sind die Kilometermarken 1 bis 97 der Vektorkarten von freenauticalchart.net (CC0, Daten des BSH).
Alles Übrige steht im „Merkblatt für die Sportschifffahrt auf dem Nord-Ostsee-Kanal“ der GDWS, Stand April 2026:
https://www.gdws.wsv.bund.de/SharedDocs/Downloads/DE/NOK_Befahrungsabgaben/Flyer/PDF_Merkbl_Spobo_dt.pdf
"""
import json
import zipfile

import chart as c

DISMAR, INFORM = 44, 102
# Die Marken des Gieselaukanals und der Eider tragen dieselben Zahlen: es gilt die nächste zum vorigen Kilometer
CELLS = ["DE5NOBRB", "DE5NONOK", "DE5OSKIL"]
START = (53.8906, 9.1389)  # Kilometer 1


def place(t):
    x, y = t.mean(0)
    return (y + 0.5) / c.PER_LAT + c.SOUTH, (x + 0.5) / c.PER_LON + c.WEST


def marks():
    found = {}
    with zipfile.ZipFile(c.ROOT / ".cache/fnc-de.zip") as z:
        for cell in CELLS:
            for kind, a, g in c.features(z.read(f"fnc-de/{cell}.S57")):
                if kind == DISMAR and g and str(a.get(INFORM, "")).isdigit():
                    found.setdefault(int(a[INFORM]), []).append(place(g[0]))
    line, last = [], START
    for km in range(1, 98):
        far = lambda p: ((p[0] - last[0]) * 111.2) ** 2 + ((p[1] - last[1]) * 65.2) ** 2
        last = min(found[km], key=far)
        line.append([round(float(v), 5) for v in last])
    return line


def main():
    line = marks()
    for a, b in zip(line, line[1:]):
        km = (((a[0] - b[0]) * 111.2) ** 2 + ((a[1] - b[1]) * 65.2) ** 2) ** 0.5
        assert 0.9 < km < 1.1, f"Lücke in den Kilometermarken: {a} {b} {km:.2f} km"
    data = {
        "first": 1,
        # Dahinter bis zur Schleuse in Holtenau, Lage der Großen Südschleuse aus der Karte
        "marks": [*line, [54.3655, 10.1421]],
        # Schleusen als Kilometer; davor je ein Punkt im tiefen Vorhafen, bis dort rechnet die Suche auf See
        "locks": [
            {"km": 1.5, "name": "Schleuse Brunsbüttel", "gate": [53.8862, 9.1347], "vhf": 13, "call": "Kiel-Kanal I"},
            {"km": 98, "name": "Schleuse Kiel-Holtenau", "gate": [54.3648, 10.15], "vhf": 12, "call": "Kiel-Kanal IV"},
        ],
        # Wartezeit und Schleusen zusammen, min. Setzung, das Merkblatt nennt keine Zeiten
        "lockMinutes": 45,
        "kmh": 12,
        # Die Grenze der Funkkanäle liegt bei Breiholz, hier an der Weiche Breiholz
        "sections": [
            {"to": 48.4, "vhf": 2, "call": "Kiel-Kanal II"},
            {"to": 98, "vhf": 3, "call": "Kiel-Kanal III"},
        ],
        "berths": [
            {"km": 1.8, "name": "Brunsbüttel, Kanal", "note": "Nordseite, höchstens 72 h"},
            {"km": 20.7, "name": "Weiche Dückerswisch", "note": "Nordseite, bis 2,40 m Tiefgang"},
            {"km": 40.5, "name": "Gieselauschleuse", "note": "vor der Schleuse, bis 2,40 m Tiefgang"},
            {"km": 66, "name": "Rendsburg, Obereidersee", "note": "Einfahrt bei km 66"},
            {"km": 70, "name": "Borgstedter See", "note": "Einfahrten bei km 67,5 und 70"},
            {"km": 85.4, "name": "Flemhuder See", "note": "Reede, ankern"},
        ],
        # Tagfahrzeit ab diesem Tag [Monat, Tag, von, bis], Stunden in MEZ. In der Sommerzeit sind es auf der Uhr
        # eine Stunde mehr, die Zeitpunkte bleiben dieselben
        "daylight": [
            [1, 1, 7.5, 17], [1, 16, 7.5, 17.5], [2, 1, 7, 18], [2, 16, 6.5, 18.5], [3, 1, 5.5, 19], [3, 16, 5, 19.5],
            [4, 1, 4.5, 20], [4, 16, 4, 20.5], [5, 1, 3.5, 21], [5, 16, 3, 21.5], [6, 1, 2.5, 22], [7, 16, 3, 21.5],
            [8, 1, 3.5, 21], [8, 16, 4, 20.5], [9, 1, 4.5, 20], [9, 16, 5, 19.5], [10, 1, 5.5, 19], [10, 16, 6, 18.5],
            [11, 1, 6.5, 17.5], [11, 16, 7, 17], [12, 1, 7.5, 17],
        ],
    }
    (c.ROOT / "data/canal.json").write_text(json.dumps(data, ensure_ascii=False) + "\n")
    print(f"{len(line)} Kilometermarken")


if __name__ == "__main__":
    main()

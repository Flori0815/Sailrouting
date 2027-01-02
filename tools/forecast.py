#!/usr/bin/env python3
"""Vorhersage für den Router: lädt GRIB2 von DWD und BSH und schreibt kleine Raster nach <ziel>.

    pip install eccodes numpy scipy
    python tools/forecast.py web/public/forecast

Der Browser kommt an die Server nicht heran (kein CORS), darum läuft das alle paar Stunden als
GitHub-Aktion. Quellen:
    Wind, Böen   DWD ICON-D2 (2 km, 48 h) und ICON-EU (7 km, 120 h), seit 12/2026 nur auf dem Dreiecksgitter
    Wellen       DWD CWAM (900 m, 78 h), außerhalb EWAM (5 km, 78 h), danach GWAM (25 km)
    Strom        BSH, Oberflächenströmung für Segler (900 m und 5 km, 3 Tage; Elbe 90 m, 2 Tage)
    Wasserstand  BSH, Messung und Vorhersage an den Pegeln der deutschen Küste
    Texte        DWD Seewetterdienst: Seewetterbericht, Küstenbericht, Warnungen, Mittelfrist
Lizenzen: DWD und BSH CC BY 4.0.

Jedes Raster: gzip, ein Byte je Wert, Reihenfolge [Größe][Zeit][Zeile von Süd][Spalte von West].
Der Strom ist zeitlich als Differenz zum Schritt davor abgelegt (packt besser). index.json beschreibt sie.

Übereinander: Der Router nimmt je Ort das feinste Raster. Ein weiteres Modell braucht nur einen Namen
`current_…` und, wenn es klein und fein ist, `detail`: Dann lädt es nur, wer dort fährt.
"""
import bz2
import gzip
import json
import re
import sys
import time
import urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import eccodes as ec
import numpy as np
from scipy.spatial import cKDTree

NWP = "https://opendata.dwd.de/weather/nwp/v1/m"
MARINE = "https://opendata.dwd.de/weather/maritime/forecast/german"
WAVE = "https://opendata.dwd.de/weather/maritime/wave_models"
# Der Freigabelink ist der einzige HTTPS-Weg; steht auf der BSH-Seite „Oberflächenströmung für Segler“
BSH = "https://filebox.bsh.de/index.php/s/Z8k9NMB3dKVpOXA/download?path=%2Fgrib2%2Ffixname&files="
ELBE = "https://filebox.bsh.de/index.php/s/Z8k9NMB3dKVpOXA/download?path=%2Fgrib2%2FElbe&files="
LEVELS = "https://gdi.bsh.de/ldproxy/rest/services/WaterLevelForecast/collections/waterlevelforecastdata/items?lang=de&f=json&limit=1000"
BOX = (3.0, 52.5, 15.5, 57.5)  # West, Süd, Ost, Nord
UTC = timezone.utc


def get(url):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=90) as r:
                return r.read()
        except OSError as e:
            if getattr(e, "code", 0) == 404 or attempt == 3:
                raise OSError(f"{url}: {e}") from e
            time.sleep(3 * 2**attempt)


def links(url):
    return re.findall(r'href="([^"./][^"]*)"', get(url).decode())


def messages(data):
    """(Kopfwerte, Werte) je Meldung; fehlende Werte NaN"""
    o = 0
    while (o := data.find(b"GRIB", o)) >= 0:
        n = int.from_bytes(data[o + 8 : o + 16], "big")
        h = ec.codes_new_from_message(data[o : o + n])
        o += n
        ec.codes_set(h, "missingValue", 1e20)
        v = ec.codes_get_values(h)
        v[v > 1e19] = np.nan
        yield h, v
        ec.codes_release(h)


def regular(h, v):
    """Regelmäßiges Gitter: Werte Süd nach Nord, dazu Länge und Breite der Zellen"""
    n = lambda k: ec.codes_get(h, k)
    a = v.reshape(n("Nj"), n("Ni"))
    lat = np.linspace(n("latitudeOfFirstGridPointInDegrees"), n("latitudeOfLastGridPointInDegrees"), n("Nj"))
    west, east = n("longitudeOfFirstGridPointInDegrees"), n("longitudeOfLastGridPointInDegrees")
    lon = np.linspace(west - 360 if west > east else west, east, n("Ni"))
    return (a, lon, lat) if lat[0] < lat[-1] else (a[::-1], lon, lat[::-1])


class Grid:
    def __init__(self, west, south, dlon, dlat, cols, rows):
        self.west, self.south, self.dlon, self.dlat, self.cols, self.rows = west, south, dlon, dlat, cols, rows
        self.lon, self.lat = west + dlon * np.arange(cols), south + dlat * np.arange(rows)

    @classmethod
    def box(cls, dlon, dlat):
        w, s, e, n = BOX
        return cls(w, s, dlon, dlat, round((e - w) / dlon) + 1, round((n - s) / dlat) + 1)

    def nearest(self, lon, lat):
        """Zeilen und Spalten der nächsten Quellzelle; außerhalb -1"""

        def pick(x, at):
            i = np.rint((at - x[0]) / (x[1] - x[0])).astype(int)
            return np.where((i < 0) | (i >= len(x)), -1, i)

        return np.ix_(pick(lat, self.lat), pick(lon, self.lon))

    def sample(self, a, lon, lat):
        r, c = self.nearest(lon, lat)
        out = a[r, c].copy()
        out[(r < 0) | (c < 0)] = np.nan
        return out


def save(folder, name, grid, start, hours, values, scale, delta=False, **more):
    """values: [Größe][Zeit][Zeile][Spalte]; 255 bzw. -128 = kein Wert"""
    signed = [s < 0 for s in scale]
    out = np.empty(values.shape, np.uint8)
    for i, s in enumerate(scale):
        v = values[i] / abs(s)
        q = np.where(np.isnan(v), -128 if signed[i] else 255, np.clip(np.rint(np.nan_to_num(v)), *((-127, 127) if signed[i] else (0, 254))))
        q = q.astype(np.int16)
        if delta:
            q[1:] -= q[:-1].copy()
        out[i] = (q & 255).astype(np.uint8)
    (folder / f"{name}.bin.gz").write_bytes(gzip.compress(out.tobytes(), 9, mtime=0))
    entry = {
        "west": grid.west, "south": grid.south, "dlon": grid.dlon, "dlat": grid.dlat, "cols": grid.cols, "rows": grid.rows,
        "start": int(start.timestamp()), "hours": [float(h) for h in hours], "scale": scale, "delta": delta, **more,
    }
    size = (folder / f"{name}.bin.gz").stat().st_size
    print(f"{name}: {start:%d.%m. %H} UTC, {len(hours)} Schritte bis +{hours[-1]} h, {size / 1e6:.1f} MB", flush=True)
    return name, entry


def icon(pool, model, hours, grid):
    """Wind und Böen des neuesten vollständigen Laufs, vom Dreiecksgitter auf `grid`"""
    # Kurze ICON-EU-Läufe (03, 09, … UTC) enden früher und fallen damit heraus
    for run in sorted(links(f"{NWP}/{model}/p/VMAX_10M/r/"), reverse=True):
        steps = links(f"{NWP}/{model}/p/VMAX_10M/r/{run}s/")
        if f"PT{hours[-1]:03}H00M.grib2" in steps:
            break
    else:
        raise RuntimeError(f"{model}: kein vollständiger Lauf")

    def field(p, hour):
        return next(messages(get(f"{NWP}/{model}/p/{p}/r/{run}s/PT{hour:03}H00M.grib2")))[1]

    def constant(p):
        base = f"{NWP}/{model}/p/{p}/r/{run}s/"
        return next(messages(get(base + links(base)[0])))[1]

    lat, lon = constant("CLAT"), constant("CLON")
    flat = lambda x, y: np.stack([x * np.cos(np.radians(55)), y], -1)
    dist, near = cKDTree(flat(lon, lat)).query(flat(*np.meshgrid(grid.lon, grid.lat)), k=3)
    weight = 1 / np.maximum(dist, 1e-6)
    weight /= weight.sum(-1, keepdims=True)
    # Böen sind das Maximum seit dem Schritt davor, zur Stunde 0 gibt es keine
    jobs = [(p, h) for p in ("U_10M", "V_10M", "VMAX_10M") for h in hours]
    fields = pool.map(lambda j: (field(j[0], max(1, j[1]) if j[0] == "VMAX_10M" else j[1])[near] * weight).sum(-1), jobs)
    values = np.array(list(fields)).reshape(3, len(hours), grid.rows, grid.cols)
    start = datetime.strptime(run.rstrip("/").replace("%3A", ":"), "%Y-%m-%dT%H:%M").replace(tzinfo=UTC)
    return start, values


def waves(pool, model, hours, grid):
    """Höhe, mittlere Energieperiode Tm-1,0 und Herkunft des neuesten vollständigen Laufs"""
    name = model.upper()
    runs = {}
    for hh in ("00", "12"):
        for f in links(f"{WAVE}/{model}/grib/{hh}/tm10/"):
            if m := re.fullmatch(rf"{name}_TM10_(\d{{10}})_(\d{{3}})\.grib2\.bz2", f):
                runs.setdefault(m[1], set()).add(int(m[2]))
    run = max((r for r, s in runs.items() if set(hours) <= s), default=None)
    if not run:
        raise RuntimeError(f"{model}: kein vollständiger Lauf")

    def field(job):
        p, h = job
        url = f"{WAVE}/{model}/grib/{run[8:]}/{p}/{name}_{p.upper()}_{run}_{h:03}.grib2.bz2"
        return grid.sample(*regular(*next(messages(bz2.decompress(get(url))))))

    values = np.array(list(pool.map(field, [(p, h) for p in ("swh", "tm10", "mwd") for h in hours])))
    return datetime.strptime(run, "%Y%m%d%H").replace(tzinfo=UTC), values.reshape(3, len(hours), grid.rows, grid.cols)


def sailors(pool, areas):
    """Nord- und Ostsee: drei Tage je Gebiet"""
    days = ("today", "today_plusone", "today_plustwo")
    return pool.map(lambda j: (j[0], get(f"{BSH}Current_{j[0]}_{j[1]}.grb2")), [(a, d) for a in areas for d in days])


def elbe(area):
    """Zwei Tage des neuesten Laufs. Der von 12 Uhr zählt seine Tage ab 1"""
    now = datetime.now(UTC)
    runs = [(now - timedelta(days=d)).replace(hour=h) for d in range(3) for h in (12, 0)]
    for run in (r for r in runs if r <= now):
        try:
            return [(area, bz2.decompress(get(f"{ELBE}Current_{area}_{run:%Y%m%d%H}_{day + run.hour // 12:02}.grb2.bz2"))) for day in (0, 1)]
        except OSError as e:
            last = e
    raise last


def currents(files, crop=False):
    """Strom zur vollen Stunde aus benachbarten Fenstern desselben BSH-Gitters"""
    parts, times = {}, set()
    for area, data in files:
        for h, v in messages(data):
            stamp = f"{ec.codes_get(h, 'validityDate')}{ec.codes_get(h, 'validityTime'):04}"
            if not stamp.endswith("00"):
                continue
            a, lon, lat = regular(h, v)
            if crop:
                i, j = (lon >= BOX[0]) & (lon <= BOX[2]), (lat >= BOX[1]) & (lat <= BOX[3])
                a, lon, lat = a[j][:, i], lon[i], lat[j]
            parts[area, stamp, ec.codes_get(h, "parameterNumber") - 2] = a.astype(np.float32), lon, lat
            times.add(stamp)
    dlon, dlat = (lambda p: (p[1][-1] - p[1][0]) / (len(p[1]) - 1), lambda p: (p[2][-1] - p[2][0]) / (len(p[2]) - 1))
    some = next(iter(parts.values()))
    dlon, dlat = dlon(some), dlat(some)
    west, south = (min(p[k][0] for p in parts.values()) for k in (1, 2))
    east, north = (max(p[k][-1] for p in parts.values()) for k in (1, 2))
    grid = Grid(west, south, dlon, dlat, round((east - west) / dlon) + 1, round((north - south) / dlat) + 1)
    times = sorted(times)
    values = np.full((2, len(times), grid.rows, grid.cols), np.nan, np.float32)
    for (_, stamp, k), (a, lon, lat) in parts.items():
        r, c = round((lat[0] - south) / dlat), round((lon[0] - west) / dlon)
        view = values[k, times.index(stamp), r : r + a.shape[0], c : c + a.shape[1]]
        np.copyto(view, a, where=~np.isnan(a))
    start = datetime.strptime(times[0], "%Y%m%d%H%M").replace(tzinfo=UTC)
    hours = [(datetime.strptime(t, "%Y%m%d%H%M").replace(tzinfo=UTC) - start) / timedelta(hours=1) for t in times]
    return grid, start, hours, values


def wind(folder, name):
    model, hours, step = {
        "wind_near": ("icon-d2", list(range(49)), (0.06, 0.036)),
        "wind_far": ("icon-eu", list(range(0, 121, 3)), (0.1, 0.0625)),
    }[name]
    grid = Grid.box(*step)
    with ThreadPoolExecutor(8) as pool:
        start, v = icon(pool, model, hours, grid)
    return save(folder, name, grid, start, hours, v, [-0.25, -0.25, 0.25])


def sea(folder, name):
    grid = Grid.box(0.1, 0.0625)
    with ThreadPoolExecutor(8) as pool:
        if name == "waves_near":
            hours = list(range(0, 79, 2))
            start, v = waves(pool, "ewam", hours, grid)
            fine_start, fine = waves(pool, "cwam", hours, grid)
            if fine_start == start:
                np.copyto(v, fine, where=~np.isnan(fine))
        else:
            hours = list(range(0, 121, 3))
            start, v = waves(pool, "gwam", hours, grid)
    return save(folder, name, grid, start, hours, v, [0.05, 0.1, 1.5])


def stream(folder, name):
    areas = {"current_db": ["db"], "current_wb": ["wb"], "current_far": ["no", "ba"]}[name]
    with ThreadPoolExecutor(3) as pool:
        grid, start, hours, v = currents(sailors(pool, areas), crop=len(areas) > 1)
    return save(folder, name, grid, start, hours, v, [-0.025, -0.025], delta=True)


# Fenster, dazu die Strecke in Worten
RIVER = {"current_elbe_1": ("AusAlt", "Elbmündung"), "current_elbe_2": ("CuxBru", "Cuxhaven bis Brunsbüttel"), "current_elbe_3": ("BruPag", "Brunsbüttel bis Pagensand"), "current_elbe_4": ("PagHam", "Pagensand bis Hamburg")}


def river(folder, name):
    area, words = RIVER[name]
    grid, start, hours, v = currents(elbe(area))
    return save(folder, name, grid, start, hours, v, [-0.025, -0.025], delta=True, detail=words)


STEP = 1800  # s zwischen zwei Wasserständen


def levels():
    """Je Pegel Wasserstand in cm über Kartennull: gemessen, danach die Kurve der Vorhersage. Wo es keine
    Kurve gibt, bleiben Hoch- und Niedrigwasser. `texts` ist der Wortlaut je Gebiet"""
    when = lambda s: int(datetime.fromisoformat(s).timestamp())
    gauges, texts = [], {}
    for f in json.loads(get(LEVELS))["features"]:
        p = f["properties"]
        datum = p["chartdatum_relative_to_gaugezero"]
        cm = lambda v: round(float(v) - datum)
        rows = [(when(r["timestamp"]), r.get("measurement"), r.get("automated_curve_forecast")) for r in p.get("curve") or []]
        rows = [(t, m if m is not None else c, m is not None) for t, m, c in rows if m is not None or c is not None]
        g = {"id": f["id"], "name": p["gauge_label"], "area": p["area"], "lat": round(p["latitude"], 4), "lon": round(p["longitude"], 4), "url": p["bsh_url_waterlevel"]}
        if len(rows) > 1:
            t, v = [r[0] for r in rows], [cm(r[1]) for r in rows]
            seen = [r[0] for r in rows if r[2]]
            first = -(-t[0] // STEP) * STEP
            at = np.arange(first, t[-1] + 1, STEP)
            g |= {"start": first, "step": STEP, "cm": np.rint(np.interp(at, t, v)).astype(int).tolist()}
            # Wo die Reihe Löcher hat, wird nichts erfunden
            gap = np.array(t)[np.minimum(np.searchsorted(t, at), len(t) - 1)] - np.array(t)[np.maximum(np.searchsorted(t, at, "right") - 1, 0)]
            g["cm"] = [None if hole > 2 * 3600 else c for c, hole in zip(g["cm"], gap)]
            if seen:
                g["measured"] = [seen[-1], v[t.index(seen[-1])]]
        tides = []
        for e in p.get("high_water_low_water") or []:
            value = next((e[k] for k in ("forecast_value", "mos_forecast_r0_value", "tidal_prediction_value") if e.get(k) not in (None, "")), None)
            if value is not None:
                # 1: Vorhersage mit Windstau, 0: nur die Tide
                tides.append([when(e["event_timestamp"]), e["event"], cm(value), int(e.get("forecast_value") is not None or e.get("mos_forecast_r0_value") is not None)])
        if tides:
            g["tides"] = tides
        if "cm" in g or tides:
            gauges.append(g)
            # Einzelne Pegel kommen ohne Text. Der Wortlaut gilt für das ganze Gebiet, ein anderer bringt ihn mit
            text = (p.get("forecast_text") or {}).get("de")
            if text:
                texts[p["area"]] = re.sub(r"\s+", " ", re.sub(r"<[^>]*>", "", text)).strip()
    if len(gauges) < 20:
        raise ValueError(f"nur {len(gauges)} Pegel")
    print(f"Wasserstand: {len(gauges)} Pegel", flush=True)
    return {"made": int(time.time()), "texts": texts, "gauges": gauges}


# Amtliche Texte des Seewetterdienstes. Der Name steht in der Meldung selbst; „LATEST“ zeigt auf die neueste
REPORTS = {"warning": "WODL45", "coast": "FQEN51", "sea": "FQEN50", "medium": "FXDL40"}


def reports(now):
    out = {}
    for name, code in REPORTS.items():
        try:
            # Rahmen aus Steuerzeichen, wie beim Fernschreiber
            text = re.sub(r"[^\n -\xff]", "", get(f"{MARINE}/{code}_EDZW_LATEST").decode("latin-1")).strip()
            # Kopf nach WMO: Tag, Stunde, Minute in UTC, ohne Monat
            day, hour, minute = map(int, re.search(r"^\S+ \S+ (\d\d)(\d\d)(\d\d)$", text, re.M).groups())
            month = now if day <= now.day + 1 else now.replace(day=1) - timedelta(days=1)
            issued = month.replace(day=day, hour=hour, minute=minute, second=0, microsecond=0)
            # Ohne neue Ausgabe bleibt die alte Datei liegen; eine Warnung von vor Tagen hilft niemandem
            if now - issued < timedelta(days=2):
                out[name] = {"issued": int(issued.timestamp()), "text": text.split("\n", 1)[1].strip(" \n=")}
        except (OSError, AttributeError, ValueError) as e:
            print(f"::warning::{name} fehlt: {e}", flush=True)
    return out


PARTS = {"wind_near": wind, "wind_far": wind, "waves_near": sea, "waves_far": sea, "current_db": stream, "current_wb": stream, "current_far": stream, **dict.fromkeys(RIVER, river)}


def main():
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    index, failed = {}, []
    with ProcessPoolExecutor(4) as pool:
        for name, job in {n: pool.submit(f, folder, n) for n, f in PARTS.items()}.items():
            try:
                index.update([job.result()])
            except Exception as e:
                failed.append(name)
                print(f"::warning::{name} fehlt: {e}", flush=True)
    if not {"wind_near", "wind_far"} & index.keys():
        sys.exit("Kein Wind, alte Vorhersage bleibt stehen")
    now = datetime.now(UTC)
    whole = {"made": int(now.timestamp()), "failed": failed, "grids": index, "reports": reports(now)}
    try:
        whole["levels"] = levels()
    except (OSError, KeyError, ValueError) as e:
        failed.append("levels")
        print(f"::warning::Wasserstand fehlt: {e}", flush=True)
    (folder / "index.json").write_text(json.dumps(whole, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()

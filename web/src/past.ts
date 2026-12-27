/**
 * Vergangenes Wetter: Wind und Wellen eines gewählten Tags aus dem Archiv von Open-Meteo, für das Seegebiet der
 * Route. Lädt nur auf Wunsch und nur dieses Gebiet; der freie Dienst zählt jeden Ort als eine Abfrage, höchstens 600
 * je Minute (https://open-meteo.com/en/terms).
 */
import type { Grid, Pos } from "./types.ts";
import type { Layer } from "./weather.ts";

export interface Past {
  kind: "past";
  /** JJJJ-MM-TT und als „12. Juli 2024“ */
  day: string;
  name: string;
  start: number;
  /** West, Süd, Ost, Nord */
  box: [number, number, number, number];
  /** Woher die Wellen sind */
  waves: string;
  layers: { wind_near: Layer; waves_near: Layer };
}

/** Der gewählte Tag und drei danach */
export const DAYS = 4;
/** Ab hier gibt es die feinen Wellenmodelle, davor nur die Reanalyse */
const FINE = "2022-01-01";
export const FIRST = "1950-01-01";
/** Orte je Raster: Zwei Tage in einer Minute müssen gehen */
const PLACES = 140;
/** So weit reicht das Gebiet über die Route hinaus, Grad */
const MARGIN = { lon: 1.2, lat: 0.7 };
const RAD = Math.PI / 180;

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const title = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric" });
/** Mitternacht Ortszeit, s seit 1970 */
export const midnight = (day: string) => new Date(`${day}T00:00:00`).getTime() / 1000;
/** Letzter Tag, zu dem auch die drei danach schon vorbei sind */
export const latest = (now: number) => iso(now - DAYS * 86_400_000);

export function around(points: Pos[]): Past["box"] {
  const [lon, lat] = [points.map((p) => p.lon), points.map((p) => p.lat)];
  return [Math.min(...lon) - MARGIN.lon, Math.min(...lat) - MARGIN.lat, Math.max(...lon) + MARGIN.lon, Math.max(...lat) + MARGIN.lat];
}
/** Liegt die Route samt etwas Raum zum Ausweichen noch im geladenen Gebiet? */
export const covers = ([w, s, e, n]: Past["box"], points: Pos[]) => points.every((p) => p.lon > w + MARGIN.lon / 3 && p.lon < e - MARGIN.lon / 3 && p.lat > s + MARGIN.lat / 3 && p.lat < n - MARGIN.lat / 3);

/** Raster über dem Gebiet, Maschen in der Natur etwa quadratisch, nie feiner als die Modelle (rund 9 km) */
export function mesh([w, s, e, n]: Past["box"]): Pick<Grid, "west" | "south" | "dlon" | "dlat" | "cols" | "rows"> {
  const wide = (e - w) * Math.cos(((s + n) / 2) * RAD);
  const side = Math.max(0.08, Math.sqrt((wide * (n - s)) / PLACES));
  const [cols, rows] = [Math.max(2, Math.floor(wide / side) + 1), Math.max(2, Math.floor((n - s) / side) + 1)];
  return { west: w, south: s, dlon: (e - w) / (cols - 1), dlat: (n - s) / (rows - 1), cols, rows };
}

type Series = Record<string, (number | null)[]>;
type Reply = { hourly: Series }[];

const signed = (v: number) => Math.max(-127, Math.min(127, Math.round(v))) & 0xff;
const plain = (v: number) => Math.max(0, Math.min(254, Math.round(v)));

/** Für Orte ganz ohne Werte (Land) der nächste mit Werten: Vor der Küste hieße eine Lücke sonst glattes Wasser */
function nearest(shape: ReturnType<typeof mesh>, reply: Reply, key: string): Reply {
  const at = (i: number) => [(i % shape.cols) * shape.dlon * Math.cos(shape.south * RAD), Math.floor(i / shape.cols) * shape.dlat];
  const known = reply.flatMap((r, i) => (r.hourly[key].some((v) => v !== null) ? [i] : []));
  return reply.map((r, i) => {
    if (!known.length || known.includes(i)) return r;
    const [x, y] = at(i);
    const far = (k: number) => Math.hypot(at(k)[0] - x, at(k)[1] - y);
    return reply[known.reduce((a, b) => (far(b) < far(a) ? b : a))];
  });
}

/** Antworten des Diensts als Raster im Format von tools/forecast.py; Lücken in der Zeit bleiben Lücken */
export function pack(shape: ReturnType<typeof mesh>, wind: Reply, sea: Reply): Past["layers"] {
  const cells = shape.cols * shape.rows;
  if (wind.length !== cells || sea.length !== cells) throw new Error("Das Archiv hat unvollständig geantwortet");
  const layer = (reply: Reply, scale: number[], empty: number[], values: (h: Series, t: number) => number[] | null): Layer => {
    const time = reply[0].hourly.time as number[];
    const block = cells * time.length;
    const data = new Uint8Array(3 * block);
    let known = 0;
    for (let t = 0; t < time.length; t++)
      for (let c = 0; c < cells; c++) {
        const v = values(reply[c].hourly, t);
        if (v) known++;
        for (let k = 0; k < 3; k++) data[k * block + t * cells + c] = v ? v[k] : empty[k];
      }
    if (!known) throw new Error("Für diesen Tag hat das Archiv nichts");
    return { meta: { ...shape, start: time[0], hours: time.map((s) => (s - time[0]) / 3600), scale, delta: false }, data };
  };
  return {
    wind_near: layer(wind, [-0.25, -0.25, 0.25], [0x80, 0x80, 255], ({ wind_speed_10m: speed, wind_direction_10m: from, wind_gusts_10m: gust }, t) => {
      const [v, d] = [speed[t], from[t]];
      if (v === null || d === null) return null;
      // Woher wird wohin. Manche Böen stehen im Archiv unter dem Wind
      return [signed((-v * Math.sin(d * RAD)) / 0.25), signed((-v * Math.cos(d * RAD)) / 0.25), plain(Math.max(v, gust[t] ?? v) / 0.25)];
    }),
    waves_near: layer(nearest(shape, sea, "wave_height"), [0.05, 0.1, 1.5], [255, 255, 255], ({ wave_height: h, wave_period: p, wave_direction: d }, t) => (h[t] === null || p[t] === null || d[t] === null ? null : [plain(h[t]! / 0.05), plain(p[t]! / 0.1), plain((d[t]! % 360) / 1.5)])),
  };
}

const loaded = new Map<string, Promise<Past>>();

/** Lädt einen Tag und die drei danach für das Gebiet um `points` */
export function recall(day: string, points: Pos[]): Promise<Past> {
  const box = around(points);
  const id = `${day} ${box.map((v) => v.toFixed(2))}`;
  const known = loaded.get(id);
  if (known) return known;
  const work = load(day, box);
  loaded.set(id, work);
  // Beim nächsten Mal neu versuchen
  work.catch(() => loaded.delete(id));
  return work;
}

async function load(day: string, box: Past["box"]): Promise<Past> {
  const shape = mesh(box);
  const list = (f: (r: number, c: number) => number) => Array.from({ length: shape.rows * shape.cols }, (_, i) => f(Math.floor(i / shape.cols), i % shape.cols).toFixed(3)).join(",");
  const start = midnight(day);
  // Die Tage des Diensts beginnen um 0 Uhr UTC, der eigene in Ortszeit: einen Tag früher anfangen
  const common = `latitude=${list((r) => shape.south + r * shape.dlat)}&longitude=${list((_, c) => shape.west + c * shape.dlon)}&start_date=${iso(start * 1000)}&end_date=${iso((start + DAYS * 86_400) * 1000)}&timeformat=unixtime&cell_selection=sea`;
  const fetched = async (url: string): Promise<Reply> => {
    let r: Response;
    try {
      r = await fetch(url);
    } catch {
      throw new Error("Vergangenes Wetter kommt aus dem Internet, und das ist gerade nicht da");
    }
    if (r.status === 429) throw new Error("Das Archiv lässt nur wenige Abfragen je Minute zu. Bitte eine Minute warten");
    if (!r.ok) throw new Error(`Das Archiv antwortet nicht richtig (${r.status})`);
    return r.json();
  };
  const fine = day >= FINE;
  const [wind, sea] = await Promise.all([
    fetched(`https://archive-api.open-meteo.com/v1/archive?${common}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=ms`),
    fetched(`https://marine-api.open-meteo.com/v1/marine?${common}&hourly=wave_height,wave_period,wave_direction${fine ? "" : "&models=era5_ocean"}`),
  ]);
  return { kind: "past", day, name: title(day), start, box, waves: fine ? "Wellenmodelle der Wetterdienste" : "ERA5, Maschen von 50 km", layers: pack(shape, wind, sea) };
}

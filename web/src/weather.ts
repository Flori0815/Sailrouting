/** Erfundenes Wetter zum Ausprobieren. Alle Formen und Zahlen hier sind frei gewählt, keine Messung steckt dahinter. */
import type { Past } from "./past.ts";
import type { Grid, Pos } from "./types.ts";

export interface Scenario {
  kind: "steady" | "front" | "low";
  /** kn und Grad (woher); beim Tief ist es der stärkste Wind */
  wind: number;
  from: number;
  /** Nach der Front */
  windAfter: number;
  fromAfter: number;
  /** Front oder Tief erreicht den Startpunkt nach so vielen Stunden */
  after: number;
  /** Abstand des Kerns beim Durchzug, sm, Nord positiv */
  offset: number;
  /** Aufschlag der Böen, % */
  gust: number;
  hs: number;
  tp: number;
  current: "forecast" | "none" | "steady";
  drift: number;
  set: number;
}
/** Dazu fester Beginn und Bezugsort, damit alle Rechenfäden dasselbe sehen */
export interface Play extends Scenario {
  start: number;
  origin: Pos;
}

/** Was statt der Vorhersage gilt: erfunden oder vergangen */
export type Stage = Play | Past;
export const isPast = (s: Stage | null): s is Past => s?.kind === "past";

export const SCENARIO: Scenario = { kind: "steady", wind: 14, from: 270, windAfter: 22, fromAfter: 310, after: 6, offset: 80, gust: 25, hs: 0.8, tp: 4, current: "forecast", drift: 1, set: 90 };
/** Vorschläge je Art */
export const KINDS: Record<Scenario["kind"], { name: string; values: Partial<Scenario> }> = {
  steady: { name: "Gleichmäßiger Wind", values: { wind: 14, from: 270 } },
  front: { name: "Front zieht durch", values: { wind: 14, from: 210, windAfter: 22, fromAfter: 300, after: 5 } },
  low: { name: "Tief zieht durch", values: { wind: 24, after: 8, offset: 80 } },
};

export const HOURS = 72;
const RAD = Math.PI / 180;
/** m/s je kn */
const KN = 1852 / 3600;
/** Peak- zu mittlerer Periode, dieselbe Umrechnung wie `PEAK` in router/src/forecast.rs */
const PEAK = 1.106;
/** Zug nach Osten, kn */
const FRONT = 25;
const LOW = 20;
/** Abstand des stärksten Winds vom Kern, sm */
const CORE = 100;

/** Wind an Ort und Stunde: kn und woher */
export function windAt(s: Play, hour: number, p: Pos): { speed: number; from: number } {
  const east = (p.lon - s.origin.lon) * 60 * Math.cos(p.lat * RAD);
  if (s.kind === "front") {
    // Eine Stunde Übergang, gedreht wird auf dem kürzeren Weg
    const part = Math.min(1, Math.max(0, hour - s.after - east / FRONT + 0.5));
    const turn = ((s.fromAfter - s.from + 540) % 360) - 180;
    return { speed: s.wind + part * (s.windAfter - s.wind), from: (s.from + part * turn + 360) % 360 };
  }
  if (s.kind === "low") {
    const x = east - (hour - s.after) * LOW;
    const y = (p.lat - s.origin.lat) * 60 - s.offset;
    const r = Math.hypot(x, y) / CORE;
    // Gegen den Uhrzeiger um den Kern, 20° nach innen
    return { speed: (s.wind * 2 * r) / (1 + r * r), from: (Math.atan2(x, y) / RAD + 70 + 720) % 360 };
  }
  return { speed: s.wind, from: s.from };
}

export type Layer = { meta: Grid; data: Uint8Array };

/** Wind und Wellen als Raster im Format von tools/forecast.py */
export function invent(s: Play): Record<"wind_near" | "waves_near", Layer> {
  const box = { west: 3, south: 52.5, dlon: 0.25, dlat: 0.25, cols: 52, rows: 21, start: s.start, hours: Array.from({ length: HOURS + 1 }, (_, i) => i), delta: false };
  const cells = box.cols * box.rows;
  const block = cells * box.hours.length;
  const [wind, waves] = [new Uint8Array(3 * block), new Uint8Array(3 * block)];
  const signed = (v: number) => Math.max(-127, Math.min(127, Math.round(v))) & 0xff;
  const plain = (v: number) => Math.max(0, Math.min(254, Math.round(v)));
  for (const t of box.hours)
    for (let c = 0; c < cells; c++) {
      const { speed, from } = windAt(s, t, { lon: box.west + box.dlon * (c % box.cols), lat: box.south + box.dlat * Math.floor(c / box.cols) });
      const i = t * cells + c;
      const v = (speed * KN) / 0.25;
      wind[i] = signed(-v * Math.sin(from * RAD));
      wind[block + i] = signed(-v * Math.cos(from * RAD));
      wind[2 * block + i] = plain(v * (1 + s.gust / 100));
      waves[i] = plain(s.hs / 0.05);
      waves[block + i] = plain(s.tp / PEAK / 0.1);
      waves[2 * block + i] = plain(from / 1.5);
    }
  return { wind_near: { meta: { ...box, scale: [-0.25, -0.25, 0.25] }, data: wind }, waves_near: { meta: { ...box, scale: [0.05, 0.1, 1.5] }, data: waves } };
}

/** Überall derselbe Strom. Aus der Vorhersage bleibt, wo Wasser ist: Das braucht der Router außerhalb der Seekarten */
export function flatten(s: Pick<Play, "current" | "drift" | "set" | "start">, { meta, data }: Layer): Layer {
  const cells = meta.cols * meta.rows;
  const drift = s.current === "none" ? 0 : s.drift;
  const out = new Uint8Array(cells * 4);
  [Math.sin(s.set * RAD), Math.cos(s.set * RAD)].forEach((part, k) => {
    const v = Math.max(-127, Math.min(127, Math.round((drift * KN * part) / -meta.scale[k]))) & 0xff;
    // Die erste Stunde steht auch bei Differenzen im Klartext
    for (let c = 0; c < cells; c++) out[2 * k * cells + c] = out[(2 * k + 1) * cells + c] = data[c] === 0x80 ? 0x80 : v;
  });
  return { meta: { ...meta, start: s.start, hours: [0, 2 * HOURS], delta: false }, data: out };
}

/** Etwas zum Überraschenlassen, in Grenzen, die der Router noch segelt */
export function surprise(): Scenario {
  const pick = (low: number, high: number, step = 1) => low + step * Math.floor(Math.random() * ((high - low) / step + 1));
  const kind = (["steady", "front", "low"] as const)[pick(0, 2)];
  const hs = pick(2, 15) / 10;
  return { kind, wind: kind === "low" ? pick(18, 26) : pick(7, 22), from: pick(0, 350, 10), windAfter: pick(10, 25), fromAfter: pick(0, 350, 10), after: pick(2, 14), offset: pick(-120, 120, 20), gust: pick(10, 35, 5), hs, tp: Math.round(3 + 2 * hs), current: "forecast", drift: 1, set: 90 };
}

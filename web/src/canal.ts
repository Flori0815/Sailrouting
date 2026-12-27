/** Nord-Ostsee-Kanal für die Anzeige. Zeiten und Schleusen rechnet der Router (router/src/canal.rs), hier steht, wo man ist */
import data from "../../data/canal.json" with { type: "json" };
import type { Plan, Pos } from "./types.ts";

/** Flags im Router: Teilschritt im Kanal; Schleuse, Warten oder Nacht am Liegeplatz */
export const CANAL = 64;
export const WAIT = 128;
export const KMH = data.kmh;
const KM = 1.852;
const WIDE = 0.4;
const DAY = 86_400;
const [WEST, EAST] = data.locks;
const mark = (i: number): Pos => ({ lat: data.marks[i][0], lon: data.marks[i][1] });
/** Versatz in sm */
const to = (a: Pos, b: Pos) => [(b.lon - a.lon) * 60 * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180), (b.lat - a.lat) * 60];

export function kmOf(p: Pos): number | null {
  let [best, km] = [WIDE, null as number | null];
  for (let i = 0; i < data.marks.length - 1; i++) {
    const [v, d] = [to(mark(i), mark(i + 1)), to(mark(i), p)];
    const f = Math.min(1, Math.max(0, (v[0] * d[0] + v[1] * d[1]) / (v[0] ** 2 + v[1] ** 2)));
    const far = Math.hypot(d[0] - f * v[0], d[1] - f * v[1]);
    if (far < best) [best, km] = [far, data.first + i + f];
  }
  return km !== null && km > WEST.km - 0.02 && (km < EAST.km - 0.02 || best < 0.03) ? km : null;
}
/** Schleuse oder Liegeplatz an dieser Stelle */
const lockAt = (p: Pos) => data.locks.find((l) => Math.hypot(...to(p, { lat: l.gate[0], lon: l.gate[1] })) < 0.05 || Math.abs((kmOf(p) ?? -9) - l.km) < 0.05);
const berthAt = (km: number) => data.berths.find((b) => Math.abs(b.km - km) < 0.05);
export function placeAt(p: Pos): string | undefined {
  const km = kmOf(p);
  return lockAt(p)?.name ?? (km === null ? undefined : berthAt(km)?.name);
}

/** Was im Kanal in diesem Teilschritt geschieht; `undefined` auf See */
export function stage(plan: Plan, i: number): string | undefined {
  const s = plan.samples[i];
  if (!(s.flags & CANAL)) return undefined;
  if (!(s.flags & WAIT)) return "Kanal unter Motor";
  const lock = lockAt(s.pos);
  if (!lock) return `Liegeplatz ${placeAt(s.pos) ?? ""}`.trim();
  return plan.samples[i + 1]?.flags & WAIT ? `Warten vor der ${lock.name}` : lock.name;
}

/** Zwischen zwei Punkten im Kanal die Kilometermarken einsetzen, damit die Linie dem Kanal folgt */
export function dense(points: Pos[]): Pos[] {
  return points.flatMap((p, i) => {
    const [a, b] = [i ? kmOf(points[i - 1]) : null, kmOf(p)];
    if (a === null || b === null) return [p];
    const [low, high] = [Math.min(a, b), Math.max(a, b)];
    const between = data.marks.map((_, k) => k).filter((k) => data.first + k > low + 0.05 && data.first + k < high - 0.05).map(mark);
    return [...(a < b ? between : between.reverse()), p];
  });
}
/** Umgekehrt: Zum Ändern stören die Marken. Start und Ziel bleiben */
export const thin = <T extends Pos>(points: T[]): T[] => points.filter((p, i) => i === 0 || i === points.length - 1 || placeAt(p) !== undefined || !data.marks.some(([lat, lon]) => Math.abs(lat - p.lat) < 1e-7 && Math.abs(lon - p.lon) < 1e-7));

/** Tagfahrzeit, in der `t` liegt, oder die nächste */
export function daylight(t: number): [number, number] {
  for (let day = Math.floor((t + 3600) / DAY); ; day++) {
    const d = new Date(day * DAY * 1000);
    const date = 100 * (d.getUTCMonth() + 1) + d.getUTCDate();
    const [, , from, end] = data.daylight.findLast(([m, n]) => 100 * m + n <= date)!;
    const clock = (h: number) => day * DAY + (h - 1) * 3600;
    if (t < clock(end)) return [clock(from), clock(end)];
  }
}

export interface Canal {
  km: number;
  up: boolean;
  vhf: number;
  call: string;
  /** Nächster Liegeplatz voraus oder die Schleuse */
  next: { name: string; km: number; note: string; time: number | null };
  /** Tagfahrzeit, in der man ist oder die als nächste kommt */
  day: [number, number];
}
/** Stand im Kanal. Die Richtung kommt vom nächsten Wegpunkt, ohne Route vom Kurs */
export function inCanal(p: Pos, target: Pos | null, cog: number | null, sog: number | null, now: number): Canal | null {
  const km = kmOf(p);
  if (km === null) return null;
  const goal = target && kmOf(target);
  const beyond = target && goal === null ? (target.lon > 9.6 ? 999 : -999) : goal;
  const i = Math.min(data.marks.length - 2, Math.floor(km - data.first));
  const v = to(mark(i), mark(i + 1));
  const up = beyond !== null && Math.abs(beyond - km) > 0.05 ? beyond > km : cog === null ? true : Math.sin((cog * Math.PI) / 180) * v[0] + Math.cos((cog * Math.PI) / 180) * v[1] >= 0;
  const stops = [...data.berths, ...data.locks.map((l) => ({ km: l.km, name: l.name, note: `UKW ${l.vhf}, ${l.call}` }))].filter((b) => (up ? b.km > km + 0.1 : b.km < km - 0.1)).sort((a, b) => Math.abs(a.km - km) - Math.abs(b.km - km));
  const lock = up ? EAST : WEST;
  const next = stops[0] ?? { km: lock.km, name: lock.name, note: "" };
  const section = data.sections.find((s) => km <= s.to) ?? data.sections.at(-1)!;
  const near = data.locks.find((l) => Math.abs(l.km - km) < 1);
  return { km, up, vhf: near?.vhf ?? section.vhf, call: near?.call ?? section.call, next: { ...next, time: sog !== null && sog > 1 ? now + ((Math.abs(next.km - km) / KM / sog) * 3600) : null }, day: daylight(now) };
}
/** Schleuse voraus: höchstens 3 sm davor, und die Route führt hinein */
export function lockAhead(p: Pos, rest: Pos[]) {
  if (kmOf(p) !== null || !rest.some((q) => kmOf(q) !== null)) return undefined;
  return data.locks.find((l) => Math.hypot(...to(p, { lat: l.gate[0], lon: l.gate[1] })) < 3);
}

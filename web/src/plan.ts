/** Rechnen und Formatieren ohne Karte und Seite, geprüft in test/unit.mjs */
import { stage } from "./canal.ts";
import { same } from "./course.ts";
import type { Plan, Pos, Sample, Settings } from "./types.ts";

/** Voreinstellung der Grenzen; in der Oberfläche änderbar */
export const DEFAULTS: Settings = {
  limits: { heel: 25, close: 42, waveDrag: 1, without: ["code0"] },
  depth: 2,
  avoidRestricted: false,
  motorBelow: 5,
  motorSpeed: 5.5,
  harbour: 1,
  maxWind: 27,
  maxHs: 2.5,
};

// Zeiten in der Zone des Geräts, wie auch das Eingabefeld der Abfahrt
const clock = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });
export const at = (t: number) => clock.format(t * 1000);
export const onDay = (t: number) => `${day.format(t * 1000).replace(",", "")} ${at(t)}`;
export const dayOf = (t: number) => day.format(t * 1000);
/** Alle halben Stunden ab jetzt, auf die Uhr gerundet, vor dem Ende der Daten */
export function departures(now: number, end: number): number[] {
  const first = 1800 * Math.ceil(now / 1800);
  return Array.from({ length: Math.max(0, Math.ceil((end - first) / 1800)) }, (_, i) => first + 1800 * i);
}
/** Betrifft der Fehler nur diese Abfahrt? Sonst fehlen Daten oder die Punkte passen nicht, dann scheitern auch alle weiteren */
export const oneOff = (error: string) => /^(Kein Weg|Der Strom|Die Suche)/.test(error);
export const number = (v: number, digits = 0) => v.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const bearing = (v: number) => `${String(Math.round(((v % 360) + 360) % 360) % 360).padStart(3, "0")}°`;
export function duration(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

/** Name und Farbgruppe je Segelstellung */
export const SAILS: Record<string, { name: string; group: keyof typeof GROUPS }> = {
  voll: { name: "Groß voll, Fock", group: "full" },
  reff1: { name: "1. Reff, Fock voll", group: "one" },
  reff1_fock80: { name: "1. Reff, Fock 80 %", group: "one" },
  reff2_fock80: { name: "2. Reff, Fock 80 %", group: "two" },
  reff2_fock60: { name: "2. Reff, Fock 60 %", group: "two" },
  reff2_fock40: { name: "2. Reff, Fock 40 %", group: "two" },
  code0: { name: "Groß voll, Code 0", group: "code0" },
  fock: { name: "Nur Fock", group: "jib" },
  motor: { name: "Motor", group: "motor" },
};
export const GROUPS = {
  full: { name: "Vollzeug", color: "#257de0" },
  one: { name: "1. Reff", color: "#f47230" },
  two: { name: "2. Reff", color: "#00b894" },
  code0: { name: "Code 0", color: "#f2a600" },
  jib: { name: "Nur Fock", color: "#ee7fac" },
  motor: { name: "Motor", color: "#6b6b6b" },
};

export interface Leg {
  first: number;
  from: Pos;
  start: number;
  end: number;
  sail: string;
  heading: number;
  twa: number;
  wind: [number, number];
  gust: number;
  hs: number;
  distance: number;
  /** Was vor diesem Schlag zu tun ist */
  action: string;
  /** Teilstück im Nord-Ostsee-Kanal, ohne Wind und Kurs */
  canal: boolean;
}

function action(before: Sample | undefined, now: Sample): string {
  if (!before) return "Ablegen";
  const tack = before.twa * now.twa < 0 && before.sail !== "motor" && now.sail !== "motor";
  const turn = tack ? (Math.abs(now.twa) < 90 ? "Wende" : "Halse") : "";
  const sail = before.sail !== now.sail ? SAILS[now.sail].name : "";
  return [turn, sail].filter(Boolean).join(", ") || "Kursänderung";
}

/** Schläge zum Abfahren: gleicher Bug, gleiche Segel, fast gleicher Kurs. Eigene Punkte bleiben alle */
export function legs(plan: Plan): Leg[] {
  const out: Leg[] = [];
  plan.samples.forEach((s, i) => {
    const next = plan.samples[i + 1]?.time ?? plan.arrival;
    const before = plan.samples[i - 1];
    const last = out.at(-1);
    const part = stage(plan, i);
    if (part) {
      if (last?.canal && last.action === part) last.end = next;
      else out.push({ first: i, from: s.pos, start: s.time, end: next, sail: s.sail, heading: s.heading, twa: 0, wind: [0, 0], gust: 0, hs: 0, distance: 0, action: part, canal: true });
      out[out.length - 1].distance += (s.sog * (next - s.time)) / 3600;
      return;
    }
    const own = s.knot ? plan.knots?.find((k) => same(k, s.pos)) : undefined;
    const what = last?.canal ? "Weiter auf See" : action(before, s);
    const bend = last ? Math.abs(((s.heading - last.heading + 540) % 360) - 180) : 0;
    if (!last || what !== "Kursänderung" || own || (s.turn && bend >= 8)) {
      out.push({ first: i, from: s.pos, start: s.time, end: next, sail: s.sail, heading: s.heading, twa: s.twa, wind: [s.wind, s.wind], gust: s.gust, hs: s.hs, distance: 0, canal: false, action: own?.name && last ? `${what} bei ${own.name}` : what });
    }
    const leg = out[out.length - 1];
    leg.end = next;
    leg.wind = [Math.min(leg.wind[0], s.wind), Math.max(leg.wind[1], s.wind)];
    leg.gust = Math.max(leg.gust, s.gust);
    leg.hs = Math.max(leg.hs, s.hs);
    leg.distance += (s.sog * (next - s.time)) / 3600;
  });
  return out;
}

/** Der Kanal in einem Satz, leer ohne Kanal */
export function throughCanal(table: Leg[]): string {
  const parts = table.filter((l) => l.canal && l.action !== "Kanal unter Motor").map((l) => (/^(Liegeplatz|Warten)/.test(l.action) ? `${l.action} bis ${at(l.end)}` : `${l.action} ${at(l.start)}`));
  return table.some((l) => l.canal) ? ["Durch den Nord-Ostsee-Kanal", parts.join(", ")].filter(Boolean).join(": ") : "";
}

/** Zustand zur Zeit `t`: Ort dazwischen, übrige Werte vom Teilschritt */
export function moment(plan: Plan, end: Pos, t: number): Sample {
  let i = plan.samples.findLastIndex((s) => s.time <= t);
  i = Math.max(0, i);
  const s = plan.samples[i];
  const next = plan.samples[i + 1] ?? { time: plan.arrival, pos: end };
  const f = Math.min(1, Math.max(0, (t - s.time) / Math.max(1, next.time - s.time)));
  return { ...s, time: t, pos: { lat: s.pos.lat + f * (next.pos.lat - s.pos.lat), lon: s.pos.lon + f * (next.pos.lon - s.pos.lon) } };
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Route mit Zeiten je Punkt; AvNav und Plotter lesen <rte>, die Zeiten zeigt AvNavs weather-route-viewer */
export function gpx(plan: Plan, end: Pos, name: string): string {
  const point = (p: Pos, t: number, label: string, text: string) =>
    `    <rtept lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><time>${new Date(t * 1000).toISOString()}</time><name>${escape(label)}</name><desc>${escape(text)}</desc></rtept>`;
  const all = legs(plan);
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Sailrouting Obrigado" xmlns="http://www.topografix.com/GPX/1/1">
  <rte>
    <name>${escape(name)}</name>
${all.flatMap((l, i) => [
    point(l.from, l.start, `WP${String(i + 1).padStart(2, "0")}`, l.canal ? l.action : `${l.action}; Kurs ${bearing(l.heading)}, ${SAILS[l.sail].name}`),
    // Im Kanal ist der Weg zwischen zwei Punkten nicht gerade
    ...(l.canal ? plan.samples.slice(l.first + 1, all[i + 1]?.first).map((s, k) => point(s.pos, s.time, `K${String(i + 1).padStart(2, "0")}-${k + 1}`, "Kanal")) : []),
  ]).join("\n")}
${point(end, plan.arrival, "Ziel", "Ankunft")}
  </rte>
</gpx>
`;
}

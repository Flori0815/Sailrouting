/** Fahrplan: geplante, gefahrene und erwartete Zeiten je Abschnitt. Ohne Karte und Seite, geprüft in test/unit.mjs */
import { passing, same } from "./course.ts";
import { duration, moment } from "./plan.ts";
import type { Plan, Pos } from "./types.ts";

/** Wie `Stop` in bord/src/state.rs */
export interface Stop {
  pos: Pos;
  /** Geplant beim Ablegen; an unterwegs eingefügten Punkten leer */
  due: number | null;
  /** Geplante Segel auf dem Weg hierher */
  sail: string | null;
  /** Wirklich dort gewesen */
  real: number | null;
}
/** Was der Router ab der jetzigen Position für den Weg zu einem Punkt erwartet */
export interface Ahead {
  time: number | null;
  sail: string | null;
  gust: number;
}
export interface Row {
  state: "done" | "now" | "next";
  pos: Pos;
  due: number | null;
  /** Gefahren oder erwartet */
  time: number | null;
  /** s, positiv = später als geplant */
  late: number | null;
  sail: string | null;
  planned: string | null;
  gust: number;
}

/** Aus dem Törnplan wird beim Ablegen der Fahrplan */
export function stopsOf(plan: Plan | null, points: Pos[]): Stop[] {
  const time = (p: Pos, i: number) => (!plan ? null : i === points.length - 1 ? plan.arrival : (plan.samples.find((s) => same(s.pos, p))?.time ?? null));
  const times = points.map(time);
  return points.map(({ lat, lon }, i) => ({ pos: { lat, lon }, due: times[i], sail: plan && i && times[i - 1] !== null ? moment(plan, points.at(-1)!, times[i - 1]!).sail : null, real: null }));
}

/** Rest der Route neu gerechnet; `points` beginnt mit der eigenen Position */
export function ahead(plan: Plan, points: Pos[]): Ahead[] {
  const times = passing(plan, points);
  return points.slice(1).map((_, i) => {
    const [from, to] = [times[i] ?? plan.departure, times[i + 1] ?? null];
    const part = plan.samples.filter((s) => s.time >= from && s.time < (to ?? from + 1));
    return { time: to, sail: part[0]?.sail ?? null, gust: Math.max(0, ...part.map((s) => s.gust)) };
  });
}

/** Zeile je Punkt: erst gefahrene, dann der jetzige Abschnitt, dann was kommt */
export function rows(stops: Stop[], at: number, next: Ahead[]): Row[] {
  return stops.map((s, i) => {
    const e = i >= at ? next[i - at] : undefined;
    const done = i < at || s.real !== null && i === stops.length - 1;
    const time = done ? s.real : (e?.time ?? null);
    return { state: done ? "done" : i === at ? "now" : "next", pos: s.pos, due: s.due, time, late: time !== null && s.due !== null ? time - s.due : null, sail: done ? null : (e?.sail ?? null), planned: s.sail, gust: done ? 0 : (e?.gust ?? 0) };
  });
}

/** Unter 3 min ist es im Plan: So genau ist weder Vorhersage noch Polare */
export const verdict = (late: number) => (Math.abs(late) < 180 ? "Im Plan" : `${duration(Math.abs(late))} ${late > 0 ? "hinter" : "vor"} Plan`);
export const signed = (late: number) => (Math.abs(late) < 60 ? "±0" : `${late > 0 ? "+" : "−"}${duration(Math.abs(late))}`);

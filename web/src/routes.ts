/** Gespeicherte Routen ordnen und wiederfinden. Ohne Karte und Seite, geprüft in test/unit.mjs */
import { kept, type Course, type Knot } from "./course.ts";
import type { SavedRoute } from "./sync.ts";
import type { Pos } from "./types.ts";

const month = new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric" });
/** Zuletzt gefahren, sonst gespeichert; Routen von früher haben kein Datum */
export const latest = (r: SavedRoute) => r.used ?? r.saved ?? 0;
export const monthOf = (r: SavedRoute) => (latest(r) ? month.format(latest(r) * 1000) : "Früher");
export const newest = (list: SavedRoute[]) => [...list].sort((a, b) => latest(b) - latest(a) || a.name.localeCompare(b.name, "de"));

const plain = (s: string) => s.toLowerCase().replaceAll("ø", "o").normalize("NFD").replace(/\p{M}/gu, "");
/** Jedes Wort muss vorkommen: im Namen, in Start und Ziel oder im Monat */
export function matches(r: SavedRoute, query: string, names: string[]): boolean {
  const text = plain([r.name, ...names, monthOf(r)].join(" "));
  return plain(query).split(/\s+/).every((w) => text.includes(w));
}

/** Dieselbe Route? Auf etwa 1 m gerundet */
export const identity = (r: { points: Pos[]; zones: Pos[][]; course?: Course | null }) => {
  const round = (l: Pos[]) => l.map((p) => [p.lat.toFixed(5), p.lon.toFixed(5)]);
  return JSON.stringify([round(r.points), r.zones.map(round), r.course ? round(r.course.points) : null, !!r.course?.drawn]);
};

/** Rückweg. Die Knicke eines Wetterwegs gelten nur für seinen Wind, darum bleiben dort nur die eigenen Punkte */
export function back(r: { points: Knot[]; course?: Course | null }): { points: Knot[]; course: Course | null } {
  const points = (r.course && !r.course.drawn ? kept(r.course.points) : r.points).toReversed();
  return { points, course: r.course?.drawn ? { ...r.course, points: r.course.points.toReversed() } : null };
}

/** Verlauf für die Übersicht: höchstens 100 Punkte */
export function outline(points: Pos[]): Pos[] {
  const every = Math.max(1, Math.ceil(points.length / 99));
  return points.filter((_, i) => i % every === 0 || i === points.length - 1).map((p) => ({ lat: +p.lat.toFixed(4), lon: +p.lon.toFixed(4) }));
}

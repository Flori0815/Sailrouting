/** Eigene Linie der Crew: Punkte ändern, ohne neu zu suchen. Ohne Karte und Seite, geprüft in test/unit.mjs */
import type { Plan, Pos } from "./types.ts";

export interface Knot extends Pos {
  name?: string;
  /** Von der Crew gesetzt oder verschoben; die übrigen stammen vom Wetterweg */
  mine?: boolean;
}
/** Wetterweg, von dem die Linie abstammt, für den Vergleich */
export interface Base {
  departure: number;
  arrival: number;
  distance: number;
  /** Unter diesen Vorgaben gerechnet */
  key: string;
}
export interface Course {
  points: Knot[];
  base: Base | null;
  /** Selbst gezeichnet, ohne Wetterweg */
  drawn?: boolean;
  /** Wetterweg, den neues Wetter nicht verschieben durfte: gesucht mit der Vorhersage von damals, von der Crew nicht angefasst */
  held?: number;
}

/** Derselbe Punkt? Auf dem Weg durch den Router kann sich die letzte Stelle ändern; Punkte liegen dort mindestens 9 m auseinander */
export const same = (a: Pos, b: Pos) => Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lon - b.lon) < 1e-7;

/** Aus dem Wetterweg eine Linie zum Ändern. Zwischenpunkte der Crew bleiben ihre */
export function fromPlan(plan: Plan, via: Knot[], key: string): Course {
  const near = (p: Pos) => via.find((v) => Math.abs(v.lat - p.lat) < 0.002 && Math.abs(v.lon - p.lon) < 0.003);
  const points = plan.path.map((p, i): Knot => {
    const v = i && i < plan.path.length - 1 ? near(p) : undefined;
    return v ? { ...p, mine: true, ...(v.name ? { name: v.name } : {}) } : { ...p };
  });
  return { points, base: { departure: plan.departure, arrival: plan.arrival, distance: plan.distance, key } };
}

export interface Spot {
  x: number;
  y: number;
}
export type Hit = { knot: number } | { edge: number } | null;
/** Abstand zur Strecke und wo auf ihr, 0 bis 1 */
export function toEdge(p: Spot, a: Spot, b: Spot): [number, number] {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const f = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
  return [Math.hypot(a.x + f * dx - p.x, a.y + f * dy - p.y), f];
}
/** Was liegt unter dem Finger? Punkte gehen vor. `points` in Bildpunkten */
export function hit(points: Spot[], p: Spot, reach: number): Hit {
  const nearest = (n: number, far: (i: number) => number) => {
    let best = { i: -1, d: reach };
    for (let i = 0; i < n; i++) if (far(i) <= best.d) best = { i, d: far(i) };
    return best.i;
  };
  const knot = nearest(points.length, (i) => Math.hypot(points[i].x - p.x, points[i].y - p.y));
  if (knot >= 0) return { knot };
  const edge = nearest(points.length - 1, (i) => toEdge(p, points[i], points[i + 1])[0]);
  return edge >= 0 ? { edge } : null;
}
/** Rechtweisender Kurs von a nach b, Grad */
export const heading = (a: Pos, b: Pos) => ((Math.atan2((b.lon - a.lon) * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180), b.lat - a.lat) * 180) / Math.PI + 360) % 360;
/** In welche Strecke gehört ein Punkt neben der Linie? In die, die den kleinsten Umweg macht */
export function belongs(points: Pos[], p: Pos): number {
  const k = Math.cos((p.lat * Math.PI) / 180);
  const far = (a: Pos, b: Pos) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * k);
  const extra = (i: number) => far(points[i], p) + far(p, points[i + 1]) - far(points[i], points[i + 1]);
  let best = 0;
  for (let i = 1; i < points.length - 1; i++) if (extra(i) < extra(best)) best = i;
  return best;
}
export const insert = (points: Knot[], edge: number, p: Knot) => points.toSpliced(edge + 1, 0, p);

/** Für die neue Suche: Start, eigene Punkte, Ziel */
export const kept = (points: Knot[]): Knot[] => points.filter((p, i) => p.mine || i === 0 || i === points.length - 1).map(({ lat, lon, name }) => ({ lat, lon, ...(name ? { name } : {}) }));

/** Nächster Teilschritt an jedem Punkt der Linie, für Zeiten und Kurse */
export const passing = (plan: Plan, points: Pos[]) => points.map((p, i) => (i === points.length - 1 ? plan.arrival : plan.samples.find((s) => s.knot && same(s.pos, p))?.time));

/** Rückgängig und Wiederholen über ganze Stände */
export class History<T> {
  private past: string[] = [];
  private future: string[] = [];
  private now: string;
  constructor(first: T) {
    this.now = JSON.stringify(first);
  }
  /** Kein Schritt der Crew: gilt als derselbe Stand */
  amend(state: T) {
    this.now = JSON.stringify(state);
  }
  /** Neuer Stand; `false`, wenn sich nichts geändert hat */
  note(state: T): boolean {
    const next = JSON.stringify(state);
    if (next === this.now) return false;
    this.past = [...this.past, this.now].slice(-60);
    this.future = [];
    this.now = next;
    return true;
  }
  get back() {
    return this.past.length > 0;
  }
  get forth() {
    return this.future.length > 0;
  }
  private move(from: string[], to: string[]): T | null {
    const next = from.pop();
    if (next === undefined) return null;
    to.push(this.now);
    this.now = next;
    return JSON.parse(next);
  }
  undo = () => this.move(this.past, this.future);
  redo = () => this.move(this.future, this.past);
}

/** Koordinate, wie man sie abliest: „54°23,4′ N“, „54 23.4“, „54,39“, „10° 11' 38" E“ */
export function coordinate(text: string, limit: number): number | null {
  const t = text.trim().toUpperCase().replace(/(\d),(\d)/g, "$1.$2");
  if (!/^[-\d.\s°'′"″NSOEW]+$/.test(t)) return null;
  const parts = t.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (!parts.length || parts.length > 3 || parts.slice(1).some((v) => v >= 60) || parts.slice(0, -1).some((v) => v % 1)) return null;
  const v = parts.reduce((s, x, i) => s + x / 60 ** i, 0);
  return v > limit ? null : /^-|[SW]/.test(t) ? -v : v;
}

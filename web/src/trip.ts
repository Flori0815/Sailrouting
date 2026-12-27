/** Törnvorbereitung: was der Plan für die Crew heißt. Ohne Seite, geprüft in test/unit.mjs */
import { getPosition, getTimes } from "suncalc";
import { WAIT } from "./canal.ts";
import { HARBOURS } from "./harbours.ts";
import { ago } from "./origins.ts";
import { at, dayOf, duration, number, onDay, type Leg } from "./plan.ts";
import { assess, deepest, NO_GO, unsure } from "./rating.ts";
import type { ForecastIndex, Plan, Pos, Settings } from "./types.ts";

/** Alles über den Törn, der gerade im Planer steht */
export interface Trip {
  name: string;
  points: Pos[];
  /** Von der Crew geänderte Linie statt des Wetterwegs */
  adjusted?: boolean;
  /** Selbst gezeichnet */
  drawn?: boolean;
  names: string[];
  zones: number;
  departure: number;
  settings: Settings;
  plan: Plan | null;
  legs: Leg[];
  goal: Pos | null;
  error: string;
  busy: boolean;
  forecast: ForecastIndex | null;
  /** Bis hier reichen Wind, Wellen und Strom gemeinsam */
  end: number;
  /** Nicht die Vorhersage: erfunden oder, mit `past`, von einem vergangenen Tag („12. Juli 2024“) */
  invented: boolean;
  past?: string | null;
}

export const miles = (a: Pos, b: Pos) => Math.hypot(b.lat - a.lat, (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180)) * 60;

/** Sonne unter dem Horizont. suncalc rechnet die Brechung ein, darum zählt der Oberrand: halber Durchmesser 0,27° */
export const dark = (t: number, p: Pos) => getPosition(new Date(t * 1000), p.lat, p.lon).altitude < -0.27;

/** Im Dunkeln unterwegs [von, bis] */
export function nights(plan: Plan): [number, number][] {
  const out: [number, number][] = [];
  const step = 300;
  let i = 0;
  for (let t = plan.departure; t < plan.arrival; t += step) {
    while (plan.samples[i + 1]?.time <= t) i++;
    // Am Liegeplatz und in der Schleuse zählt die Nacht nicht
    if (plan.samples[i].flags & WAIT || !dark(t, plan.samples[i].pos)) continue;
    const last = out.at(-1);
    const next = Math.min(plan.arrival, t + step);
    if (last && last[1] >= t) last[1] = next;
    else out.push([t, next]);
  }
  return out;
}

/** Auf- und Untergang der Sonne auf dem Weg, der Reihe nach */
export function sun(plan: Plan): { time: number; up: boolean; night: number }[] {
  const out: { time: number; up: boolean; night: number }[] = [];
  const place = (t: number) => plan.samples[Math.max(0, plan.samples.findLastIndex((s) => s.time <= t))].pos;
  for (let day = plan.departure - 86_400; day < plan.arrival + 86_400; day += 86_400) {
    for (const up of [true, false]) {
      let time = day;
      let night = 0;
      // Der Ort hängt von der Zeit ab: zweimal nachrechnen reicht bei Bootstempo
      for (let i = 0; i < 2; i++) {
        const p = place(time);
        const s = getTimes(new Date(day * 1000), p.lat, p.lon);
        const [edge, civil] = up ? [s.sunrise, s.dawn] : [s.sunset, s.dusk];
        if (!edge) return out;
        time = edge.getTime() / 1000;
        night = civil ? civil.getTime() / 1000 : time;
      }
      if (time > plan.departure && time < plan.arrival && !out.some((o) => Math.abs(o.time - time) < 3600)) out.push({ time, up, night });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

export interface Refuge {
  name: string;
  /** Luftlinie von der Route, sm */
  distance: number;
  /** Zeit der größten Nähe */
  time: number;
}
/** Häfen nah am Weg, in der Reihenfolge der Fahrt */
export function refuges(plan: Plan, ends: Pos[], within = 10): Refuge[] {
  return HARBOURS.flatMap(([, list]) => list)
    .map(([name, lat, lon]) => {
      const p = { lat, lon };
      const near = plan.samples.reduce((a, s) => (miles(s.pos, p) < miles(a.pos, p) ? s : a));
      return { name, distance: miles(near.pos, p), time: near.time, end: ends.some((e) => miles(e, p) < 2) };
    })
    .filter((r) => !r.end && r.distance <= within)
    .sort((a, b) => a.time - b.time)
    .map(({ end: _, ...r }) => r);
}

/** Flag im Router: Land, Flach oder Sperrfläche. Kommt nur auf eigenen Linien vor */
const BLOCKED = 1;
/** Zeiten [von, bis], in denen die Linie über ein Hindernis führt */
export function blocked(plan: Plan): [number, number][] {
  const out: [number, number][] = [];
  plan.samples.forEach((s, i) => {
    if (!(s.flags & BLOCKED)) return;
    const end = plan.samples[i + 1]?.time ?? plan.arrival;
    const last = out.at(-1);
    if (last && last[1] === s.time) last[1] = end;
    else out.push([s.time, end]);
  });
  return out;
}

export type Level = "fine" | "look" | "over";
export const VERDICTS: Record<Level, string> = { fine: "Innerhalb eurer Grenzen", look: "Genau hinsehen", over: "Über euren Grenzen" };

/** Ohne die Zeile zur Tiefe, wo sie schon bei der Skala steht */
export const besides = (reasons: string[]) => reasons.filter((r) => !r.startsWith("Tiefe nachsehen"));

/** Misst den Plan an den eigenen Grenzen. Kein Urteil, ob die Fahrt sicher ist */
export function judge(trip: Trip, now: number, warnings = 0): { level: Level; reasons: string[] } {
  const { plan: p, settings: s } = trip;
  const over: string[] = [];
  const look: string[] = [];
  if (!p) return { level: "look", reasons: ["Es gibt noch keine Route."] };
  const hits = blocked(p);
  if (hits.length) over.push(`Eure Linie führt ${hits.length > 1 ? `an ${hits.length} Stellen` : `um ${at(hits[0][0])}`} über Land, Flach unter ${number(s.depth, 1)} m${trip.zones ? " oder eine Sperrfläche" : ""}. Punkt verschieben!`);
  if (p.maxWind > s.maxWind) over.push(`Wind bis ${number(p.maxWind)} kn, eure Grenze ist ${number(s.maxWind)} kn.`);
  if (p.maxHs > s.maxHs) over.push(`Wellen bis ${number(p.maxHs, 1)} m, eure Grenze ist ${number(s.maxHs, 1)} m.`);
  const rating = assess(p, [], s, trip.invented ? null : (trip.forecast?.levels ?? null));
  // Was hier noch fehlt: zu wenig Wasser oder zu viel Lage
  if (rating.level === NO_GO && !over.length) over.push(`Um ${at(rating.time)}: ${rating.why}.`);
  if (unsure(rating.water)) look.push(`${deepest(rating.water)}.`);
  if (p.maxGust > s.maxWind && p.maxWind <= s.maxWind) look.push(`Böen bis ${number(p.maxGust)} kn liegen über eurer Windgrenze von ${number(s.maxWind)} kn.`);
  if (warnings) look.push(`Der Seewetterdienst warnt für ${warnings === 1 ? "ein Gebiet" : `${warnings} Gebiete`} auf dem Weg.`);
  const night = nights(p).reduce((a, [x, y]) => a + y - x, 0);
  if (night > 900) look.push(`${duration(night)} im Dunkeln.`);
  if (p.arrival > trip.end) look.push(`Ab ${onDay(trip.end)} fehlt ein Teil der Vorhersage.`);
  const run = (trip.forecast?.grids.wind_near ?? trip.forecast?.grids.wind_far)?.start;
  if (!trip.invented && run !== undefined && now - run > 18 * 3600) look.push(`Der Windlauf ist ${ago(now - run)} alt.`);
  look.push(...p.notes.map((n) => `${n}.`));
  return { level: over.length ? "over" : look.length ? "look" : "fine", reasons: [...over, ...look] };
}

/** „Sa 26.12. 16:00 bis 23:22“, der zweite Tag nur, wenn er ein anderer ist */
export const span = (p: Plan) => `${onDay(p.departure)} bis ${dayOf(p.departure) === dayOf(p.arrival) ? at(p.arrival) : onDay(p.arrival)}`;
export const summary = (t: Trip) =>
  t.plan ? `Törnplan ${t.name}: ${span(t.plan)}, ${duration(t.plan.arrival - t.plan.departure)}, ${number(t.plan.distance, 1)} sm. Vorhergesagt Wind bis ${number(t.plan.maxWind)} kn, Böen ${number(t.plan.maxGust)} kn, Wellen bis ${number(t.plan.maxHs, 1)} m.` : "";

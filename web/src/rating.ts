/** Wie wird die Fahrt? Von Kaffeesegeln bis No-Go, dazu die flachste Stelle. Ohne Seite, geprüft in test/unit.mjs */
import motions from "../../data/motion.json" with { type: "json" };
import { CANAL } from "./canal.ts";
import { height, nearest } from "./levels.ts";
import { at, number, type Leg } from "./plan.ts";
import type { Levels, Plan, Pos, Sample, Settings } from "./types.ts";

export const SCALE = [
  { name: "Kaffeesegeln", text: "Der Becher bleibt stehen." },
  { name: "Angenehm", text: "Lebhaft, aber unter Deck geht noch alles." },
  { name: "Sportlich", text: "Festhalten, Ölzeug, kochen wird mühsam." },
  { name: "Ruppig", text: "Anstrengend, nur für eine eingespielte Crew." },
  { name: "No-Go", text: "Über euren Grenzen oder zu wenig Wasser." },
] as const;
export const NO_GO = 4;

const G = 9.81;
/** Bis hierher gilt die Stufe; das Größte zählt */
export const STEPS = {
  /**
   * Senkrechtbeschleunigung im Cockpit, Effektivwert in m/s². 0,05 g (Passagiere) und 0,10 g (Kopfarbeit) nach
   * Nordforsk 1987, zitiert in Lange u. a. 2024, doi:10.1088/1742-6596/2875/1/012021, Tabelle 1;
   * 0,20 g (Arbeit auf Fischereifahrzeugen) nach Tello u. a. 2011, zitiert in Iqbal u. a. 2022, Tabelle 6
   */
  heave: [0.05 * G, 0.1 * G, 0.2 * G],
  /** Rollen, Effektivwert in Grad, aus denselben Tabellen */
  roll: [2.5, 3, 6],
  /** Mittlere Lage, Grad. Setzung */
  heel: [10, 16, 22],
  /** Scheinbarer Wind, kn: Obergrenzen von Beaufort 3, 4 und 5. Welche Stufe dazu gehört, ist eine Setzung */
  wind: [10, 16, 21],
};
/** Tiefgang mit Ausrüstung, m; wie im Router (chart.rs) */
export const DRAFT = 1.537;
/** Weniger Wasser unter dem Kiel, m: zu wenig, und: genau hinsehen. Setzungen */
export const NO_WATER = 0.3;
export const LITTLE = 1;
/**
 * Ab dieser Kartentiefe, m, ist das flache Ende kein Beweis: „2 m“ heißt in der Karte meist 2 bis 5 m.
 * Dann bleibt es bei „nachsehen“, sonst wäre bei wenig Wasser fast jede Hafenausfahrt ein No-Go
 */
const VAGUE = 2;
export const unsure = (w: Water | null) => !!w && w.keel < NO_WATER && w.chart >= VAGUE;
/** So weit gilt ein Pegel, sm: mit Tide nur nah, in der Ostsee ändert sich der Stand langsam mit dem Ort. Setzungen */
const REACH = { tide: 8, still: 30 };

/** Woher die Wellen kommen, vom Bug aus: 0 von vorn, 180 von hinten */
export const from = (s: Pick<Sample, "waveFrom" | "heading">) => Math.abs(((((s.waveFrom - s.heading) % 360) + 540) % 360) - 180);

/** Schaukeln nach der Zeitsimulation von SailSim, zwischen den Rasterpunkten linear */
export function motion(hs: number, tp: number, angle: number): { roll: number; heave: number } {
  if (!(hs > 0) || !Number.isFinite(tp) || !Number.isFinite(angle)) return { roll: 0, heave: 0 };
  const top = motions.hs.at(-1)!;
  const place = (axis: number[], v: number) => {
    const x = Math.min(Math.max(v, axis[0]), axis.at(-1)!);
    const i = Math.min(Math.max(0, axis.findLastIndex((a) => a <= x)), axis.length - 2);
    return [i, (x - axis[i]) / (axis[i + 1] - axis[i])];
  };
  const [[i, f], [j, g], [k, h]] = [place(motions.hs, hs), place(motions.tp, tp), place(motions.from, angle)];
  const mix = (field: number[]) => {
    let sum = 0;
    for (const [a, u] of [[i, 1 - f], [i + 1, f]]) for (const [b, v] of [[j, 1 - g], [j + 1, g]]) for (const [c, w] of [[k, 1 - h], [k + 1, h]]) sum += u * v * w * field[(a * motions.tp.length + b) * motions.from.length + c];
    // Über der höchsten gerechneten Welle wächst die Bewegung mit der Höhe weiter
    return sum * Math.max(1, hs / top);
  };
  return { roll: mix(motions.roll), heave: mix(motions.heave) };
}

export interface Water {
  time: number;
  pos: Pos;
  /** Karte, m unter Kartennull: das flache Ende des Tiefenbereichs */
  chart: number;
  /** Pegel über Kartennull, m; `null`, wenn keiner nah genug ist */
  level: number | null;
  gauge: string;
  /** Wassertiefe und Wasser unter dem Kiel, m */
  depth: number;
  keel: number;
}

function water(s: Sample, levels: Levels | null): Water | null {
  if (s.depth == null) return null;
  const near = levels && nearest(levels, s.pos, REACH.still);
  const fits = near && near.distance <= (near.gauge.tides?.length ? REACH.tide : REACH.still);
  const h = fits ? height(near.gauge, s.time) : null;
  const depth = s.depth + (h?.cm ?? 0) / 100;
  return { time: s.time, pos: s.pos, chart: s.depth, level: h && h.cm / 100, gauge: h ? near!.gauge.name : "", depth, keel: depth - DRAFT };
}

const step = (limits: number[], v: number) => (limits.findLastIndex((l) => v > l) + 1);
const side = (angle: number) => (angle < 30 ? "von vorn" : angle < 70 ? "schräg von vorn" : angle < 110 ? "von der Seite" : angle < 150 ? "schräg von hinten" : "von hinten");

/** Stufe eines Teilschritts und was sie bestimmt */
function rate(s: Sample, w: Water | null, set: Settings): { level: number; why: string } {
  const no: string[] = [];
  if (s.flags & 1) no.push("Land, Flach oder Sperrfläche");
  if (w && w.keel < NO_WATER && !unsure(w)) no.push(w.keel < 0 ? "zu flach für euren Tiefgang" : `nur ${number(w.keel, 1)} m unter dem Kiel`);
  if (s.wind > set.maxWind) no.push(`Wind ${number(s.wind)} kn, eure Grenze ist ${number(set.maxWind)} kn`);
  if (s.hs > set.maxHs) no.push(`Wellen ${number(s.hs, 1)} m, eure Grenze ist ${number(set.maxHs, 1)} m`);
  if (s.over) no.push("in Böen zu viel Lage für jedes Segel");
  if (no.length) return { level: NO_GO, why: no.join(", ") };
  if (s.flags & CANAL) return { level: 0, why: "ruhiges Wasser im Kanal" };
  const angle = from(s);
  const m = motion(s.hs, s.tp, angle);
  const shake = Math.max(step(STEPS.heave, m.heave), step(STEPS.roll, m.roll));
  const all: [number, string][] = [
    [shake, `${["schaukelt kaum", "schaukelt etwas", "schaukelt kräftig", "schaukelt heftig"][shake]}, Wellen ${number(s.hs, 1)} m ${side(angle)}`],
    [step(STEPS.heel, s.heel), `Lage ${number(s.heel)}°`],
    [step(STEPS.wind, s.aws), `scheinbarer Wind ${number(s.aws)} kn`],
  ];
  const level = Math.max(...all.map((a) => a[0]));
  return { level, why: level ? all.filter((a) => a[0] === level).map((a) => a[1]).join(", ") : "wenig Lage, wenig Welle" };
}

export interface Rated {
  level: number;
  why: string;
  time: number;
  /** Flachste Stelle; `null`: ohne Karte oder im Kanal */
  water: Water | null;
}
export interface Rating extends Rated {
  /** Sekunden je Stufe */
  spent: number[];
  /** Härter, aber zu kurz, um die Route zu prägen */
  peak: Rated | null;
  legs: Rated[];
}

/** Kürzer als das, s, prägt eine Stufe die Route nicht; auf kurzen Törns ein Zehntel der Zeit. Setzung */
const BRIEF = 900;
/** Jeder Abschnitt so hart wie seine härteste Stelle, die Route so hart wie das, was länger dauert. No-Go zählt immer */
export function assess(plan: Plan, legs: Leg[], set: Settings, levels: Levels | null): Rating {
  const spent = SCALE.map(() => 0);
  const steps = plan.samples.map((s, i) => {
    const w = water(s, levels);
    const r = { ...rate(s, w, set), time: s.time, water: w };
    spent[r.level] += (plan.samples[i + 1]?.time ?? plan.arrival) - s.time;
    return r;
  });
  const worst = (list: Rated[]): Rated => {
    const hard = list.reduce((a, b) => (b.level > a.level ? b : a), list[0] ?? { level: 0, why: "keine Teilschritte", time: plan.departure });
    const flat = list.reduce<Water | null>((a, b) => (b.water && (!a || b.water.depth < a.depth) ? b.water : a), null);
    return { ...hard, water: flat };
  };
  const top = worst(steps);
  const enough = Math.min(BRIEF, (plan.arrival - plan.departure) / 10);
  let level = top.level;
  while (level > 0 && level < NO_GO && spent.slice(level).reduce((a, b) => a + b, 0) < enough) level--;
  const peak = level < top.level ? top : null;
  // Ohne die kurze Spitze; gibt es die Stufe selbst gar nicht, bleibt die nächstleichtere
  const whole = peak ? { ...worst(steps.filter((s) => s.level <= level)), water: top.water } : top;
  return { ...whole, peak, spent, legs: legs.map((l, i) => worst(steps.slice(l.first, Math.max(l.first + 1, legs[i + 1]?.first ?? steps.length)))) };
}

/** „4,2 m“, tief genug ohne Nachkommastelle */
export const metres = (w: Water | null) => (!w ? "" : w.chart >= 62.5 ? "über 60 m" : `${number(Math.max(0, w.depth), w.depth < 10 ? 1 : 0)} m`);
export const shallow = (w: Water | null) => (!w ? "" : w.keel < NO_WATER ? "none" : w.keel < LITTLE ? "little" : "");
/** Woraus die Tiefe entsteht */
export const origin = (w: Water) => `Karte ${number(w.chart, 1)} m, ${w.level === null ? "kein Pegel in der Nähe" : `Pegel ${w.gauge} ${w.level < 0 ? "−" : "+"}${number(Math.abs(w.level), 1)} m`}`;
export const deepest = (w: Water | null) => (w ? unsure(w) ? `Tiefe nachsehen: um ${at(w.time)} vielleicht nur ${metres(w)}, Tiefgang ${number(DRAFT, 1)} m` : `Geringste Tiefe ${metres(w)} um ${at(w.time)}, ${w.keel < 0 ? `${number(-w.keel, 1)} m zu wenig` : `${number(w.keel, 1)} m unter dem Kiel`}` : "Tiefe unbekannt, hier gibt es keine Karte");

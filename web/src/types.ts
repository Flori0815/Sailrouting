import type { Knot } from "./course.ts";

export interface Pos {
  lat: number;
  lon: number;
}

export interface Settings {
  limits: { heel: number; close: number; waveDrag: number; without: string[] };
  depth: number;
  avoidRestricted: boolean;
  motorBelow: number;
  motorSpeed: number;
  harbour: number;
  maxWind: number;
  maxHs: number;
}

export interface Request {
  points: Pos[];
  departure: number;
  settings: Settings;
  zones: Pos[][];
  /** Genau diese Punkte abfahren, statt zu suchen */
  fixed?: boolean;
  /** Der Start liegt auf See, dort ist kein Hafen */
  atSea?: boolean;
  brief: boolean;
}

/** Zustand zu Beginn eines Teilschritts, Einheiten wie im Router: kn, Grad, m, s seit 1970 */
export interface Sample {
  pos: Pos;
  time: number;
  /** Beginnt an einem Punkt aus `Plan.path` */
  knot: boolean;
  turn: boolean;
  sail: string;
  wind: number;
  windFrom: number;
  gust: number;
  twa: number;
  aws: number;
  awa: number;
  heel: number;
  gustHeel: number;
  heading: number;
  stw: number;
  sog: number;
  cog: number;
  drift: number;
  set: number;
  hs: number;
  tp: number;
  waveFrom: number;
  flags: number;
  over: boolean;
  /** Der Kurs liegt nicht an, es geht mit kurzen Schlägen nach Luv */
  short: boolean;
  tideRepeated: boolean;
  /** Geringste Tiefe unter Kartennull bis zum nächsten Teilschritt, m; `null` ohne Karte und im Kanal */
  depth: number | null;
}

export interface Plan {
  departure: number;
  arrival: number;
  distance: number;
  motorHours: number;
  tacks: number;
  gybes: number;
  maxWind: number;
  maxGust: number;
  maxHs: number;
  maxHeel: number;
  upwind: number;
  /** Alle Punkte, an denen sich der Kurs ändert, mit Start und Ziel */
  path: Pos[];
  samples: Sample[];
  isochrones: [number, [Pos, Pos][]][];
  notes: string[];
  /** Eigene Linie der Crew statt des Wetterwegs, setzt der Planer */
  knots?: Knot[];
}

/** Beschreibung eines Rasters, siehe router/src/forecast.rs */
export interface Grid {
  west: number;
  south: number;
  dlon: number;
  dlat: number;
  cols: number;
  rows: number;
  start: number;
  hours: number[];
  scale: number[];
  delta: boolean;
  /** Feines Raster für ein kleines Gebiet, hier dessen Name. Lädt nur bei Bedarf */
  detail?: string;
}
/** Pegel. Höhen in cm über Kartennull, Zeiten in s seit 1970 */
export interface Gauge extends Pos {
  id: string;
  name: string;
  area: string;
  url: string;
  /** Kurve in gleichen Abständen, erst gemessen, dann vorhergesagt */
  start?: number;
  step?: number;
  cm?: (number | null)[];
  /** Letzte Messung: Zeit, Höhe */
  measured?: [number, number];
  /** Zeit, HW oder NW, Höhe, 1 mit Windstau oder 0 nur Tide */
  tides?: [number, "HW" | "NW", number, 0 | 1][];
}
export interface Levels {
  made: number;
  /** Wortlaut der Vorhersage je Gebiet */
  texts: Record<string, string>;
  gauges: Gauge[];
}
/** Texte des Seewetterdienstes; `issued` in s seit 1970 */
export type Reports = Partial<Record<"warning" | "coast" | "sea" | "medium", { issued: number; text: string }>>;
export interface ForecastIndex {
  made: number;
  reports?: Reports;
  levels?: Levels;
  failed: string[];
  grids: Record<string, Grid>;
}

/** Wahrer Wind und Wellen vom Bug aus */
export interface TargetWind {
  tws: number;
  /** Stärkste Böe, kn */
  gust: number;
  twa: number;
  hs: number;
  tp: number;
  waves: number;
  limits: Settings["limits"];
}
/** Was die Polare dazu sagt; `sail` leer: nicht segelbar */
export interface Target {
  speed: number;
  heel: number;
  sail: string;
}

export type Job =
  | { id: number; kind: "plan"; request: Request }
  | { id: number; kind: "target"; wind: TargetWind }
  | { id: number; kind: "field"; places: Float64Array; time: number };

export type Answer =
  | { kind: "ready"; forecast: ForecastIndex }
  | { kind: "failed"; error: string }
  | { id: number; kind: "plan"; plan?: Plan; error?: string }
  | { id: number; kind: "target"; target: Target }
  | { id: number; kind: "field"; values: Float32Array };

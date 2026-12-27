/** Woher jede Angabe kommt, auf welchem Weg, wie alt sie ist. Ohne Seite, geprüft in test/unit.mjs */
import type { ForecastIndex, Grid } from "./types.ts";

export type State = "good" | "old" | "bad" | "off";
export const STATES: Record<State, string> = { good: "frisch", old: "älter", bad: "veraltet", off: "fehlt" };

export interface Origin {
  id: string;
  group: "Wetter" | "Karte" | "Boot" | "Abgleich";
  name: string;
  /** Wer die Angabe macht */
  maker: string;
  /** Stationen vom Urheber bis zu diesem Bildschirm */
  path: string[];
  /** Woher sie gerade kommt, in einem Satz */
  now: string;
  /** Sekunden, null = unbekannt oder ohne Alter */
  age: number | null;
  /** Wie die Uhr dafür zählt: Rechenlauf, Ausgabe, Messung … */
  since: string;
  until?: number;
  state: State;
  /** Was man dazu wissen sollte */
  note: string;
}

export interface Status {
  good: number | null;
  error: string | null;
  count: number;
  progress: [number, number] | null;
}
export interface System {
  version: string;
  clock: number;
  status: Record<string, Status>;
  charts: Record<string, { name?: string; bounds?: string; minzoom?: string; maxzoom?: string }>;
  forecast: { made: number; shipped: boolean };
  /** Ist ein Repo für den Abgleich eingerichtet? */
  synced: boolean;
  /** Adresse des Pi im Bordnetz */
  address: string | null;
  /** Verteiler für andere Programme im Bordnetz */
  share: { port: number; clients: number; error: string | null };
}
export type Sensors = Record<string, { from: string; age: number }>;

export interface Known {
  now: number;
  /** An Bord, sonst null */
  system: System | null;
  sensors: Sensors | null;
  forecast: ForecastIndex | null;
  invented: boolean;
  past?: string | null;
  /** Stand der Tiefenkarte, JJJJ-MM-TT */
  depths: string | null;
  sync: { on: boolean; good: number | null; error: string | null };
}

/** Alter in Worten: „jetzt“, „12 s“, „5 min“, „3 h“, „6 Tage“ */
export function ago(s: number): string {
  if (s < 5) return "jetzt";
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86_400)} Tage`;
}
/** Schwellen in Sekunden: Setzungen nach dem Takt, in dem Neues erscheint */
const rate = (age: number, good: number, old: number): State => (age < good ? "good" : age < old ? "old" : "bad");
const H = 3600;
const DAY = 24 * H;
const end = (g: Grid) => g.start + H * g.hours.at(-1)!;
/** Aus „fnc-de 2026-12-21“ */
const dated = (text: string | undefined | null) => {
  const m = text?.match(/\d{4}-\d\d-\d\d/);
  return m ? Date.parse(`${m[0]}T00:00:00Z`) / 1000 : null;
};

const SENSORS: Record<string, [string, string]> = {
  position: ["Position", "Vom GPS des Boots. Fällt sie 10 s aus, gibt es einen Alarm."],
  speed: ["Fahrt und Kurs über Grund", "Vom GPS. Im Stand würfelt es den Kurs, darum fehlt er unter 0,3 kn."],
  water: ["Fahrt durchs Wasser", "Vom Logge-Geber im Rumpf. Bewuchs lässt ihn zu wenig zeigen."],
  depth: ["Tiefe", "Vom Echolot. Bezug ist das, was im Gerät eingestellt ist: Oberfläche, Kiel oder Geber."],
  apparent: ["Wind an Bord", "Gemessen wird der scheinbare Wind im Masttopp. Den wahren rechnet der Plotter daraus mit Fahrt und Kurs."],
  heading: ["Kurs des Bugs", "Vom Kompass, mit der Missweisung aus dem Bordnetz."],
  ais: ["Schiffe (AIS)", "Vom AIS-Empfänger. Nicht jedes Schiff sendet, kleine oft gar nicht."],
};

export function origins(k: Known): Origin[] {
  const out: Origin[] = [];
  const board = k.system !== null;
  const { status } = k.system ?? { status: {} as Record<string, Status> };
  const feed = status.forecast;
  const way = ["DWD und BSH", "GitHub, alle 3 h", ...(board ? ["Pi", "dieser Bildschirm"] : ["dieser Bildschirm"])];
  const checked = feed?.good ? `, zuletzt geprüft vor ${ago(k.now - feed.good)}` : "";
  const from = !board
    ? "Mit dem Öffnen dieser Seite geladen"
    : k.system!.forecast.shipped
      ? `Mit dem Programm auf den Pi gekommen, seither nichts Neueres${checked}`
      : `Vom Pi, der es aus dem Internet geholt hat${checked}`;
  const offline = feed?.error ? `. Gerade: ${feed.error}` : "";

  const grid = (id: string, name: string, maker: string, near: string, far: string, good: number, old: number, note: string, clock?: [string, number]) => {
    const f = k.forecast;
    const g = f?.grids[near] ?? f?.grids[far];
    const base = { id, group: "Wetter" as const, name, maker, path: way, note };
    if (k.past) {
      const made: Record<string, [string, string]> = {
        wind: ["Open-Meteo aus Modellen von ECMWF", "Nachgerechnet aus Messungen und Modell. Ab 2017 Maschen von 9 km, davor 25 km"],
        waves: ["Open-Meteo aus Modellen der Wetterdienste und ERA5", "Ab 2022 Maschen von 5 bis 25 km, davor 50 km, in engen Gewässern dann nur ein Anhalt"],
        current: ["Fehlt", "Vergangenen Strom gibt es im Archiv nicht. Die Route rechnet ohne; in Elbe und Nordsee stimmen die Zeiten deshalb nicht"],
      };
      return out.push({ ...base, maker: made[id][0], path: ["Archiv von Open-Meteo", "dieser Bildschirm"], now: `Wetter vom ${k.past}, keine Vorhersage`, note: made[id][1], age: null, since: "", state: "bad" });
    }
    if (k.invented) return out.push({ ...base, maker: "Erfunden, unter „Anderes Wetter“", path: ["dieser Bildschirm"], now: "Ausgedacht zum Üben, gilt nicht", age: null, since: "", state: "bad" });
    if (!g) return out.push({ ...base, now: f ? "Fehlt im letzten Paket" : "Noch nicht geladen", age: null, since: "", state: "off" });
    const [since, start] = clock ?? ["Rechenlauf", g.start];
    const age = k.now - start;
    const last = Math.max(...[near, far].flatMap((n) => (f!.grids[n] ? [end(f!.grids[n])] : [])));
    out.push({ ...base, now: from + offline, age, since, until: last, state: last < k.now ? "bad" : rate(age, good, old) });
  };
  grid("wind", "Wind und Böen", "Deutscher Wetterdienst, ICON-D2 (2 km, 48 h), danach ICON-EU (7 km)", "wind_near", "wind_far", 9 * H, 18 * H, "Alle 3 h ein neuer Lauf. Er rechnet gut 2 h, darum ist auch der neueste schon ein paar Stunden alt. Gewitterböen trifft kein Modell genau.");
  grid("waves", "Wellen", "Deutscher Wetterdienst, CWAM (900 m) und EWAM (5 km), danach GWAM", "waves_near", "waves_far", 20 * H, 30 * H, "Zwei Läufe am Tag. Angegeben ist die kennzeichnende Höhe; einzelne Wellen werden fast doppelt so hoch.");
  const stream = ["current_wb", "current_db", "current_far"].find((n) => k.forecast?.grids[n]) ?? "current_wb";
  grid("current", "Strom", "Bundesamt für Seeschifffahrt und Hydrographie", stream, "current_far", 14 * H, 26 * H, "Oberflächenstrom, zwei Läufe am Tag. Es gilt immer das feinste Modell, das am Ort rechnet: Elbe bis Hamburg 90 m (2 Tage), deutsche Küste, Belte und westliche Ostsee 900 m, sonst 5 km. An den Rändern gehen sie ineinander über. Das Alter zählt ab dem Abholen, den Lauf nennt die Datei nicht.", ["Abgeholt", k.forecast?.made ?? k.now]);

  const texts = k.forecast?.reports ?? {};
  const issued = Object.values(texts).map((r) => r.issued);
  const report = texts.coast ?? texts.sea ?? texts.warning;
  out.push({
    id: "report", group: "Wetter", name: "Seewetterbericht und Warnungen", maker: "Deutscher Wetterdienst, Seewetterdienst Hamburg", path: way,
    now: report ? from + offline : "Fehlt im letzten Paket",
    age: issued.length ? k.now - Math.max(...issued) : null, since: "Ausgabe", state: report ? rate(k.now - Math.max(...issued), 7 * H, 13 * H) : "off",
    note: "Von Menschen geschrieben. Er geht vor, wenn das Modell etwas anderes sagt. Neue Ausgaben erscheinen etwa alle 3 h; eine Warnung kann inzwischen neuer sein.",
  });

  const levels = k.forecast?.levels;
  out.push({
    id: "levels", group: "Wetter", name: "Wasserstand", maker: "Bundesamt für Seeschifffahrt und Hydrographie", path: ["Pegel", "BSH", ...way.slice(1)],
    now: levels ? from + offline : "Fehlt im letzten Paket", age: levels ? k.now - levels.made : null, since: "Abgeholt", state: levels ? rate(k.now - levels.made, 9 * H, 18 * H) : "off",
    note: "Gemessen und vorhergesagt an den Pegeln der deutschen Küste, mit Windstau. Die Routensuche rechnet nicht damit, sie nimmt die Tiefen der Karte.",
  });

  // Karten
  const [id, chart] = Object.entries(k.system?.charts ?? {}).sort(([a], [b]) => a.localeCompare(b))[0] ?? [];
  const made = dated(chart?.name);
  const loading = Object.entries(status).find(([n, s]) => n.startsWith("chart ") && s.progress)?.[1].progress;
  out.push({
    id: "chart", group: "Karte", name: "Seekarte (Bild)", maker: "freenauticalchart.net aus Daten des BSH",
    path: board ? ["BSH", "freenauticalchart.net", ...(id ? ["Pi"] : []), "dieser Bildschirm"] : ["BSH", "freenauticalchart.net", "dieser Bildschirm"],
    now: loading ? `Pi lädt gerade, ${Math.round((100 * loading[0]) / loading[1])} %` : id ? "Vom Pi, geht ohne Internet" : `${board ? "Noch nicht auf dem Pi, kommt" : "Kommt"} Stück für Stück aus dem Internet`,
    age: made === null ? null : k.now - made, since: "Ausgabe", state: id ? (made === null ? "good" : rate(k.now - made, 60 * DAY, 180 * DAY)) : board ? "old" : "good",
    note: "Kein amtliches Kartenwerk. Außerhalb deutscher Gewässer zeigt sie OpenStreetMap ohne Tiefen.",
  });
  const depths = dated(k.depths);
  out.push({
    id: "depths", group: "Karte", name: "Tiefen für die Routensuche", maker: "Aus derselben Seekarte gerechnet, Zellen von rund 90 m", path: ["BSH", "freenauticalchart.net", "Programm"],
    now: "Liegt dem Programm bei", age: depths === null ? null : k.now - depths, since: "Stand", state: depths === null ? "good" : rate(k.now - depths, 120 * DAY, 365 * DAY),
    note: "Bei Kartennull, ohne Wasserstand. Meist nur in Stufen: „2 m“ heißt 2 bis 5 m.",
  });

  // Boot
  out.push({
    id: "polar", group: "Boot", name: "Fahrt und Segel", maker: "Simulation der Obrigado (SailSim)", path: ["Messbriefe und Pläne", "SailSim", "Programm"], now: "Liegt dem Programm bei", age: null, since: "", state: "good",
    note: "Gerechnet, nicht gemessen. Bei Wellen von der Seite und von achtern bremst sie vermutlich zu wenig.",
  });
  if (k.sensors) {
    for (const [name, [title, note]] of Object.entries(SENSORS)) {
      const s = k.sensors[name];
      const age = s?.age ?? null;
      out.push({
        id: name, group: "Boot", name: title, maker: "Instrumente an Bord", path: ["Geber", s?.from ?? "Gateway", "Pi", "dieser Bildschirm"], note,
        now: s ? (s.from === "Simulation" ? "Simulation, nicht euer Boot" : `Über ${s.from}`) : "Seit dem Start nichts empfangen",
        // AIS schweigt auch, wenn einfach niemand in der Nähe ist
        age, since: "Messung", state: age === null ? "off" : s.from === "Simulation" ? "old" : name === "ais" ? rate(age, 180, 1e9) : rate(age, 5, 10),
      });
    }
  }

  // Abgleich
  out.push({
    id: "sync", group: "Abgleich", name: "Logbuch und Routen", maker: "Ihr", path: board ? ["Pi", "privates Repo auf GitHub", "Homepage"] : ["privates Repo auf GitHub", "dieser Bildschirm"],
    now: !k.sync.on ? (board ? "Nur auf dem Pi, noch kein Abgleich eingerichtet" : "Nicht verbunden: Routen liegen nur in diesem Browser") : k.sync.error ? `Wartet: ${k.sync.error}` : "Auf allen Geräten gleich",
    age: k.sync.on && k.sync.good ? k.now - k.sync.good : null, since: "Abgleich", state: !k.sync.on ? "off" : k.sync.error ? "old" : "good",
    note: "Der Pi schreibt zuerst bei sich und gleicht ab, sobald Internet da ist. Es geht nichts verloren.",
  });
  if (board) out.push({ id: "program", group: "Abgleich", name: "Programm", maker: "github.com/Flori0815/Sailrouting", path: ["GitHub", "Pi"], now: `Fassung ${k.system!.version}. Sucht alle 30 min nach einer neuen, nie unterwegs`, age: null, since: "", state: "good", note: "Startet eine neue Fassung nicht richtig, kommt die alte zurück." });
  return out;
}

const RANK: State[] = ["good", "off", "old", "bad"];
/** Kurzfassung für die Leiste oben */
export function digest(list: Origin[], board: boolean): { name: string; text: string; state: State; id: string }[] {
  const worst = (ids: string[]) => ids.map((i) => list.find((o) => o.id === i)!).reduce((a, b) => (RANK.indexOf(b.state) > RANK.indexOf(a.state) ? b : a));
  const line = (name: string, o: Origin, text = o.age === null ? STATES[o.state] : ago(o.age)) => ({ name, text, state: o.state, id: o.id });
  const wind = list.find((o) => o.id === "wind")!;
  const weather = worst(["wind", "waves", "current"]);
  const other = wind.maker.startsWith("Erfunden") ? "erfunden" : wind.path[0].startsWith("Archiv") ? "von damals" : null;
  const out = [other ? line("Wetter", wind, other) : weather.state === "good" ? line("Wetter", wind) : line(weather.id === "wind" ? "Wetter" : weather.name, weather)];
  if (board) {
    const gps = list.find((o) => o.id === "position");
    if (gps) out.push(line("GPS", gps, gps.now.startsWith("Simulation") ? "Simulation" : undefined));
    out.push(line("Karte", list.find((o) => o.id === "chart")!, list.find((o) => o.id === "chart")!.now.startsWith("Vom Pi") ? "an Bord" : "online"));
  }
  const sync = list.find((o) => o.id === "sync")!;
  if (sync.state !== "off") out.push(line("Logbuch", sync));
  return out;
}

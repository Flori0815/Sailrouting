/** Törnplaner: Punkte setzen, rechnen, Törnplan und Abfahrten zeigen */
import { simButton, simLink } from "./sim.ts";
import type { Marker } from "maplibre-gl";
import { Client } from "./client.ts";
import { belongs, coordinate, heading, fromPlan, History, insert, kept, passing, same, type Course, type Knot } from "./course.ts";
import { $, attempt, button, field, make, toast } from "./dom.ts";
import { expert } from "./expert.ts";
import type { Glyphs, Kind } from "./glyphs.ts";
import { HARBOURS } from "./harbours.ts";
import { area, dot, line, marker, spot, type Feature, type Sheet } from "./map.ts";
import { at, bearing, dayOf, DEFAULTS, departures, duration, gpx, GROUPS, legs, moment, number, oneOff, onDay, SAILS, type Leg, throughCanal } from "./plan.ts";
import type { Bench } from "./pilot.ts";
import { startLibrary } from "./library.ts";
import { back, identity, outline } from "./routes.ts";
import { isOpen, nameAt, nameNear, places, show as bubble, shut, startPlaces } from "./places.ts";
import { dense, thin } from "./canal.ts";
import { stopsOf, type Stop } from "./schedule.ts";
import { startShaping } from "./shape.ts";
import { blocked, besides, judge, miles, VERDICTS, type Trip } from "./trip.ts";
import { assess } from "./rating.ts";
import { chip, depth, scale } from "./scale.ts";
import { along } from "./report.ts";
import { covers, FIRST, latest, midnight, recall } from "./past.ts";
import { isPast, KINDS, SCENARIO, surprise, type Scenario, type Stage } from "./weather.ts";
import { LocalStore, newId, type SavedRoute, type Store } from "./sync.ts";
import type { ForecastIndex, Plan, Pos, Request, Settings } from "./types.ts";

interface Route {
  points: Pos[];
  zones: Pos[][];
}
interface Memory extends Route {
  /** Geänderte Linie; ohne sie gilt der Wetterweg */
  course: Course | null;
  /** Von unterwegs geplant: Der Start ist der Ort des Boots, die Route heißt wie die laufende */
  under: string | null;
  /** Eigener Name, sonst Start und Ziel */
  title: string | null;
  /** Woher geladen oder wohin gespeichert, und was dort steht */
  origin: { id: string; key: string } | null;
  /** Wetterweg und eigene Zeichnung liegen nebeneinander: der gerade nicht gezeigte Stand */
  other: Stand | null;
  settings: Settings;
  scenario: Scenario;
}

type Stand = Pick<Memory, "points" | "course" | "under" | "title" | "origin">;

const STORE = "sailrouting-obrigado";
const START: Pos[] = [{ lat: 54.391, lon: 10.194 }, { lat: 54.19, lon: 12.085 }];
const store: Memory = (() => {
  const fresh = { points: START, zones: [], course: null, under: null, title: null, origin: null, other: null, settings: DEFAULTS, scenario: SCENARIO };
  try {
    const old = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    return { ...fresh, ...old, course: old.course?.held ? null : (old.course ?? null), scenario: { ...SCENARIO, ...old.scenario }, settings: { ...DEFAULTS, ...old.settings, limits: { ...DEFAULTS.limits, ...old.settings?.limits } } };
  } catch {
    return fresh;
  }
})();
const keep = () => {
  try {
    localStorage.setItem(STORE, JSON.stringify(store));
  } catch {
    // Privates Fenster: Dann merkt sich die Seite nichts
  }
};

export interface Host {
  sheet: Sheet;
  client: Client;
  glyphs: Glyphs;
  store: () => Store;
  /** Ist die Route gerade zu sehen, darf man sie auf der Karte ändern? */
  active: () => boolean;
  editing: () => boolean;
  /** Der Törn hat sich geändert */
  changed: (trip: Trip) => void;
  /** Weiter zum Überblick */
  onward: () => void;
  /** Eigene Position, an Bord */
  here: () => Pos | null;
  /** Route zum Abfahren an den Plotter geben, nur an Bord */
  /** Läuft an Bord nur eine Übung? */
  practice: () => boolean;
  drive: ((name: string, points: Pos[], under: boolean, stops: Stop[]) => Promise<void>) | null;
}

export function startPlanner({ sheet, client: real, glyphs, store: shelf, active: visible, editing: editable, changed: tell, onward, here, drive, practice }: Host) {
const map = sheet.map;
/** „Meine Routen“ ist offen: Dann zeigt die Karte alle, nicht die eine */
let browsing = false;
const active = () => visible() && !browsing;
const editing = () => editable() && !browsing;
const drawn = () => !!store.course?.drawn;
/** Linie der Crew. Ein Wetterweg, den nur neues Wetter eingefroren hat, ist keine */
const edited = () => (store.course && !store.course.held ? store.course : null);
/** Rechnet mit der Vorhersage, mit erfundenem oder mit vergangenem Wetter */
let client = real;
let play: Stage | null = null;
const past = () => (isPast(play) ? play : null);
let forecast: ForecastIndex | null = null;
let forecastEnd = 0;
/** So weit reichen Wind, Wellen und Strom gemeinsam */
let dataEnd = 0;
let plan: Plan | null = null;
let table: Leg[] = [];
let now = 0;
let departure = 900 * Math.ceil(Date.now() / 900_000);
let pins: Marker[] = [];
const boat = marker('<svg class="boat" viewBox="-15 -15 30 30" width="30" height="30"><path d="M0-13C6-5 6 5 4 12H-4C-6 5-6-5 0-13Z" fill="#16212e" stroke="#fff" stroke-width="2"/></svg>', { rotationAlignment: "map" });
boat.getElement().style.pointerEvents = "none";
const overview = () => sheet.fit((plan?.samples.map((s) => s.pos) ?? []).concat(store.points));

// Route bearbeiten

type Mode = "none" | "point" | "zone";
let mode: Mode = "none";
let fence: Pos[] = [];

function setMode(next: Mode) {
  if (mode === "zone" && fence.length >= 3) {
    store.zones.push(fence);
    changed();
  }
  fence = [];
  mode = next;
  $("add").ariaPressed = String(mode === "point");
  $("zone").ariaPressed = String(mode === "zone");
  $("zone").textContent = mode === "zone" ? "Fläche schließen" : "Sperrfläche zeichnen";
  const hint = mode === "zone" ? "Ecken der Fläche antippen, dann schließen." : mode === "point" ? "Auf die Karte tippen: Der Punkt kommt vor das Ziel." : store.points.length < 2 && !drawn() ? `Auf die Karte tippen, um ${store.points.length ? "das Ziel" : "den Start"} zu setzen.` : "";
  $("hint").textContent = hint;
  $("hint").hidden = !hint;
  $("map").classList.toggle("picking", hint !== "");
  if (next !== "none") setShape(false);
  drawFences();
}

function drawFences() {
  sheet.set("zones", [...store.zones.map((z) => area(z, { kind: "zone" })), ...(fence.length > 1 ? [line(fence)] : []), ...fence.map((p) => dot(p, { kind: "corner" }))]);
  $("zones").replaceChildren(
    ...store.zones.map((_, i) => {
      const b = make("button", { type: "button", textContent: `Sperrfläche ${i + 1} löschen` });
      b.onclick = () => {
        store.zones.splice(i, 1);
        changed();
        drawFences();
      };
      return b;
    }),
  );
}

map.on("click", ({ lngLat }) => {
  if (!editing() || shape.on) return;
  const p = { lat: lngLat.lat, lon: lngLat.lng };
  if (mode === "zone") {
    fence.push(p);
    drawFences();
  } else if (drawn()) {
    if (store.points.length < 2) append(p);
  } else if (mode === "point" || store.points.length < 2) {
    store.points.splice(store.points.length < 2 ? store.points.length : -1, 0, p);
    reroute();
    setMode("none");
  }
});

const degrees = (v: number, [plus, minus]: [string, string]) => `${Math.floor(Math.abs(v))}°${number((Math.abs(v) % 1) * 60, 1)}′ ${v < 0 ? minus : plus}`;
const place = (p: Pos) => nameAt(p) ?? `${degrees(p.lat, ["N", "S"])} ${degrees(p.lon, ["O", "W"])}`;
/** Für Überschriften: auch ohne genauen Treffer der Hafen nebenan */
const title = (p: Pos) => nameAt(p) ?? (nameNear(p) ? `bei ${nameNear(p)}` : place(p));
/** Für Namen: Mit „vor Laboe“ findet man eine Route wieder, mit Koordinaten nicht */
function short(p: Pos) {
  const off = nameNear(p, 15);
  return (nameAt(p) ?? nameNear(p) ?? (off ? `vor ${off}` : place(p))).split(", ")[0];
}
const label = (i: number) => (i === 0 ? "S" : i === store.points.length - 1 ? "Z" : String(i));

function drawPoints() {
  pins.forEach((p) => p.remove());
  pins = [];
  $("points").replaceChildren(
    ...store.points.map((p, i) => {
      const pin = marker(`<span class="pin">${label(i)}</span>`, { draggable: true }).setLngLat(spot(p));
      pin.on("dragend", () => {
        const { lat, lng } = pin.getLngLat();
        const p = { lat, lon: lng };
        if (edited() || shape.on) return commit(course().points.with(i ? -1 : 0, p));
        moveEnd(i, p);
      });
      pins.push(pin);
      const select = make("select", { ariaLabel: i === 0 ? "Start" : i === store.points.length - 1 ? "Ziel" : `Wegpunkt ${i}` });
      const known = nameAt(p);
      if (!known) select.append(new Option(`${degrees(p.lat, ["N", "S"])}  ${degrees(p.lon, ["O", "W"])}`, "", true, true));
      if (places().length) select.append(make("optgroup", { label: "Eigene Orte" }, ...places().map((o) => new Option(o.name, `${o.lat},${o.lon}`, false, o.name === known))));
      for (const [group, list] of HARBOURS) {
        select.append(make("optgroup", { label: group }, ...list.map(([name, lat, lon]) => new Option(name, `${lat},${lon}`, false, name === known))));
      }
      if (drive) select.append(new Option("Eigene Position", "here"));
      select.onchange = () => {
        const own = here();
        if (select.value === "here" && !own) return drawPoints();
        const [lat, lon] = select.value === "here" ? [own!.lat, own!.lon] : select.value.split(",").map(Number);
        moveEnd(i, { lat, lon });
        overview();
      };
      const remove = make("button", { type: "button", textContent: "✕", ariaLabel: "Punkt entfernen" });
      remove.onclick = () => {
        store.points.splice(i, 1);
        reroute();
        setMode("none");
      };
      const role = i === 0 ? "Von" : i === store.points.length - 1 ? "Nach" : "Über";
      return make("li", {}, make("span", {}, make("b", { textContent: label(i) }), role), select, ...(store.points.length > 2 ? [remove] : []));
    }),
  );
  showPins();
}
/** An einer eigenen Linie stehen nur Start und Ziel als Nadel, dazwischen ihre Punkte */
const showPins = () => pins.forEach((p, i) => (active() && ((!edited() && !shape.on) || i === 0 || i === pins.length - 1) ? p.addTo(map) : p.remove()));

$("add").onclick = () => setMode(mode === "point" ? "none" : "point");
$("zone").onclick = () => setMode(mode === "zone" ? "none" : "zone");
$("turn").onclick = () => {
  if (drawn()) return commit(course().points.toReversed());
  if (edited()) {
    commit(course().points.toReversed());
    return void search(false);
  }
  store.points.reverse();
  store.under = null;
  reroute();
};

// Abfahrt

const when = $<HTMLInputElement>("departure");
const local = (t: number) => new Date(t * 1000 - new Date(t * 1000).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
when.onchange = () => {
  const t = new Date(when.value).getTime() / 1000;
  if (Number.isFinite(t)) departTo(t);
};
function departTo(t: number) {
  settle();
  if (store.course?.held) store.course = null;
  departure = t;
  when.value = local(t);
  // Beim Rückblick zählt der Tag, der im Feld steht
  const p = past();
  const day = local(t).slice(0, 10);
  if (p && (t < p.start || t > p.start + 86_400) && day >= FIRST && day <= latest(Date.now())) return void lookBack(day);
  calculate();
}

// Boot und Grenzen

type Field = [string, string, (s: Settings) => number, (s: Settings, v: number) => void, number, number, number];
const FIELDS: Field[] = [
  ["Mindesttiefe, m", "Kartentiefe ohne Tide; Tiefgang 1,54 m. Karten kennen meist nur die Stufen 2, 5 und 10 m", (s) => s.depth, (s, v) => (s.depth = v), 1.5, 10, 0.5],
  ["Höchste Lage, Grad", "Auch in Böen; darüber wird gerefft", (s) => s.limits.heel, (s, v) => (s.limits.heel = v), 10, 35, 1],
  ["Höchste Höhe am Wind, Grad", "Zum wahren Wind. Zwei Dehler-37-Messbriefe: 39 bis 45°", (s) => s.limits.close, (s, v) => (s.limits.close = v), 30, 60, 1],
  ["Wind meiden ab, kn", "Umwege ja, Sperre nein", (s) => s.maxWind, (s, v) => (s.maxWind = v), 10, 45, 1],
  ["Wellen meiden ab, m", "", (s) => s.maxHs, (s, v) => (s.maxHs = v), 0.5, 6, 0.1],
  ["Motor unter, kn Wind", "0 = nur segeln", (s) => s.motorBelow, (s, v) => (s.motorBelow = v), 0, 12, 0.5],
  ["Fahrt unter Motor, kn", "Annahme, bitte an eure Marschfahrt anpassen", (s) => s.motorSpeed, (s, v) => (s.motorSpeed = v), 2, 8, 0.1],
  ["Motor am Hafen, sm", "Auch in Engstellen; 0 = nie", (s) => s.harbour, (s, v) => (s.harbour = v), 0, 5, 0.1],
  ["Bremswirkung der Wellen", "1 = Modell, 0,5 = in hohen Wellen eher wie die Zeitsimulation", (s) => s.limits.waveDrag, (s, v) => (s.limits.waveDrag = v), 0, 1.5, 0.1],
];
const CHECKS: [string, string, (s: Settings) => boolean, (s: Settings, v: boolean) => void][] = [
  ["Code 0 an Bord", "Bis 16 kn scheinbarem Wind", (s) => !s.limits.without.includes("code0"), (s, v) => (s.limits.without = v ? [] : ["code0"])],
  ["Schutzgebiete meiden", "Alle Gebiete mit Befahrensregeln", (s) => s.avoidRestricted, (s, v) => (s.avoidRestricted = v)],
];
function drawForm() {
  const line = (name: string, note: string, input: HTMLInputElement) => make("label", { className: "field" }, make("span", {}, name, ...(note ? [make("small", { textContent: note })] : [])), input);
  $("form").replaceChildren(
    ...CHECKS.map(([name, note, get, set]) => {
      const input = make("input", { type: "checkbox", checked: get(store.settings) });
      input.onchange = () => {
        set(store.settings, input.checked);
        changed();
      };
      return line(name, note, input);
    }),
    ...FIELDS.map(([name, note, get, set, min, max, step]) => {
      const input = make("input", { type: "number", min: String(min), max: String(max), step: String(step), value: String(get(store.settings)) });
      input.onchange = () => {
        const v = input.valueAsNumber;
        if (Number.isFinite(v)) set(store.settings, Math.min(max, Math.max(min, v)));
        input.value = String(get(store.settings));
        changed();
      };
      return line(name, note, input);
    }),
    make("p", {}, make("button", { type: "button", textContent: "Vorgaben wiederherstellen", onclick: () => ((store.settings = structuredClone(DEFAULTS)), drawForm(), changed()) })),
  );
}

// Rechnen

const request = (t: number, brief: boolean): Request => ({ points: brief ? (edited()?.points ?? store.points) : (store.course?.points ?? store.points), fixed: (brief ? edited() : store.course) !== null, atSea: store.under !== null, departure: t, settings: store.settings, zones: store.zones, brief });
let running = false;
let again = false;
let failure = "";
const trip = (): Trip => ({
  name: store.points.length > 1 ? routeName() : "",
  points: store.points,
  adjusted: edited() !== null,
  names: store.points.map(title),
  drawn: drawn(),
  zones: store.zones.length,
  departure,
  settings: store.settings,
  plan,
  legs: table,
  goal: plan && goal(),
  error: failure,
  busy: running,
  forecast,
  end: dataEnd,
  invented: play !== null,
  past: past()?.name ?? null,
});
let comparing = 0;

// Was für eine Linie ist das, mit welchem Wetter, und gibt es eine bessere?

/** Plan vor dem neuen Wetter, bis der neue da ist */
let since: { departure: number; arrival: number } | null = null;
let news = "";
/** Vorschlag der neuen Suche. Er liegt gestrichelt neben der Linie und gilt erst nach „Übernehmen“ */
let offer: { points: Knot[]; via: boolean; plan: Plan | null; error: string } | null = null;
const later = (s: number) => `${duration(Math.abs(s))} ${s < 0 ? "früher" : "später"}`;
/** Die Crew hat etwas geändert: Vorschlag und Meldung gelten nicht mehr */
function settle() {
  offer = null;
  news = "";
}
/** Start oder Ziel versetzen. Eine Linie der Crew bleibt dabei erhalten, den Weg zum neuen Ziel schlägt der Router vor */
function moveEnd(i: number, p: Pos) {
  if (edited() && store.points.length > 1 && (i === 0 || i === store.points.length - 1)) {
    const { points } = course();
    commit(points.with(i ? -1 : 0, { ...p, mine: true }));
    [store.title, store.origin] = [null, null];
    keep();
    drawKeep();
    if (!drawn()) void search(false);
    return;
  }
  if (!i) store.under = null;
  if (store.points.length <= i) store.points.push(p);
  else store.points[i] = p;
  reroute();
}
async function search(via: boolean) {
  if (!forecast || store.points.length < 2) return;
  setShape(false);
  const mine = kept(course().points);
  const mark = { points: via ? mine : [mine[0], mine.at(-1)!], via, plan: null as Plan | null, error: "" };
  offer = mark;
  drawWay();
  try {
    mark.plan = await client.plan({ ...request(departure, false), points: mark.points, fixed: false });
  } catch (e) {
    mark.error = (e as Error).message;
  }
  if (offer !== mark) return;
  drawWay();
  drawTrack();
  if (mark.plan && active()) sheet.fit([...mark.plan.path, ...(plan?.samples.map((s) => s.pos) ?? [])]);
}
function decline() {
  offer = null;
  drawWay();
  drawTrack();
}
function accept() {
  const { points } = offer!;
  store.points = points.map(({ lat, lon }) => ({ lat, lon }));
  store.course = null;
  changed();
  toast("Neuer Weg übernommen", "Rückgängig", () => travel(history.undo()));
}
function drawWay() {
  const box = $("way");
  const c = store.course;
  box.hidden = store.points.length < 2 || !forecast;
  if (box.hidden) return;
  const own = c?.points.filter((p, i) => p.mine && i && i < c.points.length - 1).length ?? 0;
  const line = !c ? "Wetterweg" : c.held ? `Wetterweg, gesucht ${at(c.held)}` : c.drawn ? "Selbst gezeichnet" : own ? `Eure Linie, ${own} ${own === 1 ? "Punkt" : "Punkte"} von euch` : "Eure Linie";
  const weather = play ? (past() ? `Wetter vom ${past()!.name}, ohne Strom` : "erfundenes Wetter") : `Wetter geholt ${dayOf(forecast!.made) === dayOf(Date.now() / 1000) ? at(forecast!.made) : onDay(forecast!.made)}`;
  const choice = (name: string, note: string, run: () => void, off = false) => make("button", { type: "button", onclick: run, disabled: off }, make("b", { textContent: name }), make("small", { textContent: note }));
  box.replaceChildren(
    make("p", { className: "way" }, make("b", { textContent: line }), ` · ${weather}`),
    ...(news ? [make("p", { className: "news", textContent: news })] : []),
    ...(offer ? [proposal(offer, own > 0)] : c ? [
      make("div", { className: "two" },
        ...(play ? [] : [choice(renewing ? "Sieht nach …" : "Wetter auffrischen", "Linie bleibt, Zeiten und Segel neu", () => void renew(true), renewing)]),
        choice("Neuen Weg suchen", "Kommt als Vorschlag daneben", () => void search(false), running)),
    ] : []),
  );
}
function proposal(o: NonNullable<typeof offer>, points: boolean) {
  const box = make("div", { className: "offer", role: "group", ariaLabel: "Vorschlag" });
  const p = o.plan;
  if (!p && !o.error) return box.append(make("p", { textContent: "Sucht einen neuen Weg …" }), make("div", { className: "row" }, button("Abbrechen", decline))), box;
  const through = make("input", { type: "checkbox", checked: o.via, role: "switch" });
  through.onchange = () => void search(through.checked);
  const [t, d] = p && plan ? [p.arrival - plan.arrival, p.distance - plan.distance] : [0, 0];
  const equal = p && plan && Math.abs(t) < 60 && Math.abs(d) < 0.1;
  const bad = plan && blocked(plan).length > 0;
  box.append(
    make("b", { textContent: o.error ? "Kein Weg gefunden" : equal ? "Eure Linie ist schon der schnellste Weg" : plan ? `Neuer Weg: ${Math.abs(t) < 60 ? "gleich schnell" : `${duration(Math.abs(t))} ${t < 0 ? "schneller" : "langsamer"}`}, ${Math.abs(d) < 0.1 ? "gleich weit" : `${number(Math.abs(d), 1)} sm ${d < 0 ? "kürzer" : "länger"}`}` : `Neuer Weg: ${number(p!.distance, 1)} sm` }),
    make("p", { textContent: o.error ? `${o.error}.` : equal ? "" : `Gestrichelt auf der Karte, Ankunft ${onDay(p!.arrival)}.${bad ? " Eure Linie führt über Land oder Flach." : ""}` }),
    ...(points ? [make("label", { className: "field" }, make("span", { textContent: "Durch unsere Punkte" }), through)] : []),
    make("div", { className: "row" }, ...(p && !equal ? [button("Übernehmen", accept, { className: "main" })] : []), button(p && !equal ? "Unsere behalten" : "Gut", decline)),
  );
  return box;
}
/** Nach dem Rechnen gleich zum Ändern öffnen */
let wanted = false;

const stand = () => ({ points: store.points, zones: store.zones, course: store.course, under: store.under, title: store.title, origin: store.origin, other: store.other });
const history = new History(stand());
function changed() {
  settle();
  history.note(stand());
  refresh();
}
/** Andere Punkte für die Suche: Eine geänderte Linie passt dann nicht mehr */
function reroute() {
  const had = edited();
  store.course = null;
  // Woandershin ist es eine andere Route
  if (ends() !== goals) [store.title, store.origin] = [null, null];
  setShape(false);
  changed();
  if (had) toast("Neuer Wetterweg statt eurer Linie", "Rückgängig", () => travel(history.undo()));
}
const ends = () => JSON.stringify([store.points[0], store.points.at(-1)]);
/** Start und Ziel beim letzten Rechnen */
let goals = ends();
function travel(to: ReturnType<typeof stand> | null) {
  if (!to) return;
  settle();
  shut();
  Object.assign(store, to);
  if (drawn() && store.points.length < 2) setShape(true);
  drawFences();
  refresh();
}
function refresh() {
  goals = ends();
  keep();
  drawSource();
  drawKeep();
  drawPoints();
  recompare();
  calculate();
}
function recompare() {
  comparing++;
  $("departures").replaceChildren();
  $("best").hidden = true;
  $("compare-go").textContent = "Abfahrten vergleichen";
}

async function calculate() {
  if (running) {
    again = true;
    return;
  }
  $("compare").hidden = store.points.length < 2 || !forecast;
  if (store.points.length < 2) return show(null);
  // Eine eigene Linie braucht kein Wetter
  if (!forecast) return store.course ? show(null, "Die Vorhersage fehlt noch") : undefined;
  // Die Route verlässt das geladene Gebiet
  if (isPast(play) && !covers(play.box, store.points)) return void lookBack(play.day).then((ok) => ok || show(null, "Für dieses Gebiet ist das vergangene Wetter nicht geladen"));
  running = true;
  tell(trip());
  // Die eigene Linie ist sofort fertig, da flackerte es nur
  if (!store.course || !plan) {
    $("result").hidden = false;
    $("result").replaceChildren(make("p", { className: "facts", textContent: "Route wird berechnet …" }));
  }
  let next: Plan | null = null;
  let error = "";
  try {
    next = await client.plan(request(departure, false));
  } catch (e) {
    error = (e as Error).message;
  }
  running = false;
  if (again) {
    again = false;
    return calculate();
  }
  show(next, error);
}

function show(next: Plan | null, error = "") {
  const before = plan && now > plan.departure ? now : 0;
  plan = named(next);
  fluid = null;
  failure = error;
  if (since) {
    news = !plan ? "Neues Wetter" : since.departure !== plan.departure ? `Neues Wetter. Ablegen war vorbei, gerechnet ist jetzt ab ${at(plan.departure)}.` : `Neues Wetter: Ankunft ${Math.abs(plan.arrival - since.arrival) < 60 ? "bleibt gleich" : later(plan.arrival - since.arrival)}.`;
    since = null;
  }
  table = plan ? legs(plan) : [];
  drawWay();
  drawResult(error);
  drawCourse();
  drawTrack();
  drawTable();
  drawStrip();
  markDeparture();
  const time = $<HTMLInputElement>("time");
  time.min = String(plan?.departure ?? departure);
  time.max = String(plan?.arrival ?? Math.max(departure + 3600, forecastEnd));
  setTime(store.course && plan && before > plan.departure && before < plan.arrival ? before : (plan?.departure ?? departure));
  tell(trip());
  if (wanted) setShape(true);
  wanted = false;
}

const rated = () => assess(plan!, table, store.settings, play ? null : (forecast?.levels ?? null));

function drawResult(error: string) {
  const box = $("result");
  box.hidden = !plan && !error;
  if (!plan && store.course) return simple(box, error);
  if (!plan) return box.replaceChildren(make("p", { className: "error", textContent: `${error}.` }));
  const p = plan;
  const facts = [`${number(p.distance, 1)} sm`, p.tacks ? `${p.tacks} ${p.tacks === 1 ? "Wende" : "Wenden"}` : "", p.motorHours > 0.02 ? `${duration(p.motorHours * 3600)} Motor` : ""];
  const { level, reasons: all } = judge(trip(), Date.now() / 1000, play ? 0 : along(forecast?.reports ?? {}, p.samples.map((s) => s.pos)).warnings.length);
  const rating = rated();
  const reasons = besides(all);
  const go = make("button", { type: "button", textContent: "Diese Route fahren", onclick: () => void ride() });
  box.replaceChildren(
    make("div", { className: "big" }, make("strong", { textContent: duration(p.arrival - p.departure) }), make("span", { textContent: `Ankunft ${onDay(p.arrival)}` })),
    make("p", { className: "facts" }, facts.filter(Boolean).join(" · "), make("br"), `Wind bis ${number(p.maxWind)} kn, Böen ${number(p.maxGust)} kn, Wellen bis ${number(p.maxHs, 1)} m`),
    ...(throughCanal(table) ? [make("p", { className: "facts", textContent: throughCanal(table) })] : []),
    scale(rating),
    make("div", { className: `verdict ${level}` }, make("b", { textContent: VERDICTS[level] }), ...reasons.slice(0, 2).map((t) => make("span", { textContent: t })), ...(reasons.length > 2 ? [make("span", { textContent: `Und ${reasons.length - 2} weitere Hinweise im Überblick.` })] : [])),
    ...(!expert() && custom() ? [make("p", { className: "hint custom", textContent: `Gerechnet mit ${custom()} aus dem Expertenmodus.` })] : []),
    make("div", { className: "row" }, make("button", { type: "button", className: "main", textContent: "Alles auf einen Blick", onclick: onward }), button(shape.on ? "Fertig" : "Route anpassen", () => setShape(!shape.on)), ...(drive && !play ? [go] : [])),
  );
}

/** Länge und Dauer einer eigenen Linie, wenn die Vorhersage nicht reicht */
const length = (points: Pos[]) => points.slice(1).reduce((s, p, i) => s + miles(points[i], p), 0);
const lasts = (sm: number) => `${duration((sm / store.settings.motorSpeed) * 3600)}`;
const pace = () => `bei ${number(store.settings.motorSpeed, 1)} kn`;
function simple(box: HTMLElement, error: string) {
  const sm = length(store.course!.points);
  box.replaceChildren(
    make("div", { className: "big" }, make("strong", { textContent: lasts(sm) }), make("span", { textContent: pace() })),
    make("p", { className: "facts", textContent: `${number(sm, 1)} sm` }),
    make("p", { className: "hint", textContent: `Ohne Wetter gerechnet, Land und Flach sind nicht geprüft. ${error}.` }),
    make("div", { className: "row" }, button(shape.on ? "Fertig" : "Route anpassen", () => setShape(!shape.on)), ...(drive && !play ? [button("Diese Route fahren", () => void ride())] : [])),
  );
}

/** Eigene Vorgaben sind ohne Expertenmodus nicht zu sehen, wirken aber weiter: dann steht es dabei */
const custom = () => [JSON.stringify(store.settings) !== JSON.stringify(DEFAULTS) ? "euren Grenzen" : "", store.zones.length ? (store.zones.length === 1 ? "einer Sperrfläche" : `${store.zones.length} Sperrflächen`) : ""].filter(Boolean).join(" und ");
/** Nach dem Umschalten des Expertenmodus: Ohne ihn darf nichts anbleiben, was man nicht mehr abschalten kann */
function simplify() {
  drawCourse();
  if (!expert()) {
    if (mode !== "none") setMode("none");
    layer = "wind";
    $("dock").classList.remove("open");
    if (play) pretend(false);
  }
  if (plan) drawResult("");
  drawTrack();
  drawStrip();
  setTime(now);
}

async function ride() {
  const points = dense(store.course?.points ?? [...table.map((l) => l.from), goal()]);
  if (!(await attempt(drive!(routeName(), points, store.under !== null, stopsOf(play ? null : plan, points))))) return;
  // Eine Übung ist keine Fahrt, und der Rest einer Route keine neue
  if (!practice() && store.under === null) await sailed();
}
function download() {
  if (!plan) return;
  const url = URL.createObjectURL(new Blob([gpx(plan, goal(), routeName() + (play ? (past() ? ` (Wetter vom ${past()!.name})` : " (erfundenes Wetter)") : ""))], { type: "application/gpx+xml" }));
  make("a", { href: url, download: `obrigado-${local(plan.departure).replace(/[-:]/g, "").replace("T", "-")}.gpx` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Letzter Punkt der gerechneten Route; er kann neben dem gesetzten Ziel liegen */
function goal(): Pos {
  return plan!.path.at(-1)!;
}

function drawTrack() {
  const on = active() ? (fluid ?? plan) : null;
  const table = on ? legs(on) : [];
  boat.remove();
  sheet.set("rings", on && expert() ? on.isochrones.flatMap(([, lines]) => lines.map((l) => line(l))) : []);
  const features: Feature[] = [];
  if (on) {
    const all = [...on.samples.map((s) => s.pos), on.path.at(-1)!];
    table.forEach((l, i) => {
      features.push(line(all.slice(l.first, (table[i + 1]?.first ?? all.length - 1) + 1), { kind: "leg", color: GROUPS[SAILS[l.sail].group].color, start: l.start }));
      // Beim Anpassen sähen Segelwechsel aus wie Punkte zum Ziehen
      if (i && !shape.on) features.push(dot(l.from, { kind: "node" }));
    });
    for (const [from, to] of blocked(on)) {
      const [a, b] = [on.samples.findIndex((s) => s.time === from), on.samples.findIndex((s) => s.time === to)];
      features.push(line(all.slice(a, (b < 0 ? all.length - 1 : b) + 1), { kind: "bad" }));
    }
    boat.setLngLat(spot(on.samples[0].pos)).addTo(map);
  } else if (active() && store.course && store.course.points.length > 1) features.push(line(dense(store.course.points), { kind: "leg", color: "#1757ac", start: departure }));
  sheet.set("voyage", features);
  sheet.set("offer", active() && offer?.plan ? [line(offer.plan.samples.length ? [...offer.plan.samples.map((s) => s.pos), offer.plan.path.at(-1)!] : offer.plan.path)] : []);
  shape.draw();
}
map.on("click", "voyage-case", (e) => active() && mode === "none" && !shape.on && e.features?.[0] && setTime(e.features[0].properties.start));

function drawTable() {
  const box = $("table");
  box.hidden = !plan;
  if (!plan) return;
  const title = trip().names.join(" → ");
  const { legs: how } = rated();
  const body = table.map((l, i) => {
    const wind = l.wind.map((w) => number(w));
    const row = make(
      "tr",
      { tabIndex: 0 },
      make("td", { textContent: at(l.start) }),
      make("td", {}, l.action, make("br"), make("span", { className: "sail", style: `background:${GROUPS[SAILS[l.sail].group].color}` }), SAILS[l.sail].name),
      ...(l.canal ? [make("td"), make("td")] : [make("td", {}, bearing(l.heading), make("br"), `${number(Math.abs(l.twa))}° ${l.twa < 0 ? "Bb" : "Stb"}`),
      make("td", {}, `${wind[0] === wind[1] ? wind[0] : wind.join("–")} kn`, make("br"), `Bö ${number(l.gust)}`)]),
      make("td", {}, number(l.distance, 1), make("br"), depth(how[i])),
      make("td", {}, chip(how[i]), l.canal ? "" : simButton(simLink(title, plan!, table, i))),
    );
    row.onclick = () => setTime(l.start, true);
    row.onkeydown = (e: KeyboardEvent) => e.key === "Enter" && e.target === row && setTime(l.start, true);
    return row;
  });
  const head = ["Zeit", "Manöver, Segel", "Kurs, Wind ein", "Wind", "sm, Tiefe", "Skala"].map((t) => make("th", { textContent: t }));
  box.replaceChildren(make("summary", { textContent: `Schläge im Einzelnen (${table.length})` }), make("table", {}, make("thead", {}, make("tr", {}, ...head)), make("tbody", {}, ...body)));
}

// Zeitleiste

const LAYERS: [Kind | null, string][] = [["wind", "Wind"], ["current", "Strom"], ["waves", "Wellen"], [null, "Aus"]];
let layer: Kind | null = "wind";
function drawLayers() {
  const used = [...new Set(table.map((l) => SAILS[l.sail].group))];
  const more = make("button", { type: "button", className: "more", textContent: $("dock").classList.contains("open") ? "Weniger" : "Mehr Werte" });
  more.onclick = () => ($("dock").classList.toggle("open"), drawLayers());
  if (!expert()) return $("layers").replaceChildren();
  $("layers").replaceChildren(
    ...LAYERS.map(([kind, name]) => {
      const b = make("button", { type: "button", textContent: name, ariaPressed: String(kind === layer) });
      b.onclick = () => {
        layer = kind;
        drawLayers();
        glyphs.show(layer, now);
      };
      return b;
    }),
    make("span", { className: "legend" }, ...used.map((g) => make("span", {}, make("i", { className: "sail", style: `background:${GROUPS[g].color}` }), GROUPS[g].name))),
    more,
  );
}

function drawStrip() {
  drawLayers();
  const box = $("strip");
  if (!plan) return box.replaceChildren();
  const p = plan;
  const wide = Math.max(300, box.clientWidth || map.getContainer().clientWidth - 28);
  // Der Schieber läuft um die halbe Knopfbreite eingerückt
  const x = (t: number) => 8 + ((wide - 16) * (t - p.departure)) / (p.arrival - p.departure);
  const top = Math.max(20, 10 * Math.ceil(p.maxGust / 10));
  const y = (v: number) => 56 - (50 * v) / top;
  const line = (get: (s: Plan["samples"][0]) => number) => "M" + [...p.samples, { ...p.samples.at(-1)!, time: p.arrival }].map((s) => `${x(s.time).toFixed(1)},${y(get(s)).toFixed(1)}`).join("L");
  const grid = [0, 1, 2].map((i) => (top * i) / 2);
  box.innerHTML = `<svg viewBox="0 0 ${wide} 74" role="img" aria-label="Wind und Böen über der Zeit, darunter die Segel">
    ${grid.map((v) => `<path d="M8,${y(v)}H${wide - 8}" stroke="var(--line)"/>`).join("")}
    <path d="${line((s) => s.gust)}" fill="none" stroke="var(--gust)" stroke-width="1.5" stroke-dasharray="4 3"/>
    <path d="${line((s) => s.wind)}" fill="none" stroke="var(--wind)" stroke-width="2"/>
    ${grid.slice(1).map((v) => `<text x="10" y="${y(v) + 11}">${number(v)} kn</text>`).join("")}
    <text x="${wide - 10}" y="11" text-anchor="end">Wind, gestrichelt Böen</text>
    ${table.map((l) => `<rect x="${x(l.start) + 0.5}" y="62" width="${Math.max(0.5, x(l.end) - x(l.start) - 1)}" height="10" fill="${GROUPS[SAILS[l.sail].group].color}"/>`).join("")}
    <path id="cursor" stroke="var(--ink)" stroke-width="1.5"/></svg>`;
  drawCursor();
}
function drawCursor() {
  const svg = $("strip").querySelector("svg");
  if (!svg || !plan) return;
  const wide = svg.viewBox.baseVal.width;
  svg.querySelector("#cursor")!.setAttribute("d", `M${8 + ((wide - 16) * (now - plan.departure)) / (plan.arrival - plan.departure)},0V74`);
}

function setTime(t: number, pan = false) {
  now = t;
  $<HTMLInputElement>("time").value = String(t);
  if (active()) glyphs.show(layer, 600 * Math.round(t / 600));
  drawCursor();
  const show = (list: [string, string][]) => $("gauges").replaceChildren(...list.map(([name, value]) => make("div", {}, make("span", { textContent: name }), value)));
  if (!plan) return show([["Zeit", onDay(t)]]);
  const s = moment(plan, goal(), t);
  boat.setLngLat(spot(s.pos)).setRotation(s.heading);
  if (pan) map.panTo(spot(s.pos));
  const i = table.findLastIndex((l) => l.start <= t);
  $("table").querySelectorAll("tbody tr").forEach((r, k) => r.classList.toggle("now", k === i));
  show([
    ["Zeit", at(t)],
    ["Wind aus", `${bearing(s.windFrom)} ${number(s.wind)} kn`],
    ["Segel", s.short ? "kurze Schläge" : SAILS[s.sail].name],
    ["Fahrt", `${number(s.stw, 1)} kn`],
    ["Über Grund", `${number(s.sog, 1)} kn`],
    ["Steuerkurs", bearing(s.heading)],
    ["Zum Bug", `${number(Math.abs(s.twa))}° ${s.twa < 0 ? "Bb" : "Stb"}`],
    ["Scheinbar", `${number(Math.abs(s.awa))}° ${number(s.aws)} kn`],
    ["Lage", `${number(s.heel)}°, in Böen ${number(s.gustHeel)}°`],
    ["Strom nach", s.drift < 0.05 ? "keiner" : `${bearing(s.set)} ${number(s.drift, 1)} kn`],
    ["Wellen", `${number(s.hs, 1)} m, ${number(s.tp, 1)} s`],
  ]);
}
$("time").oninput = () => setTime(Number($<HTMLInputElement>("time").value));
new ResizeObserver(() => active() && drawStrip()).observe($("map"));

// Abfahrten vergleichen

function markDeparture() {
  $("departures").querySelectorAll("button").forEach((b) => (b.ariaPressed = String(Number(b.dataset.time) === departure)));
}
/** Eine Zeile je Abfahrt; sie bleibt stehen, damit Blättern und Antippen beim Rechnen gehen */
function departureRow(p: Plan) {
  const extra = [`Böen ${number(p.maxGust)} kn`, `Wellen ${number(p.maxHs, 1)} m`, p.upwind > 0.05 ? `${number(100 * p.upwind)} % am Wind` : "", p.motorHours > 0.3 ? `Motor ${duration(p.motorHours * 3600)}` : ""];
  const bar = make("span", { className: "bar" });
  const button = make("button", { type: "button" }, at(p.departure), bar, duration(p.arrival - p.departure), make("small", { textContent: extra.filter(Boolean).join(" · ") }));
  button.dataset.time = String(p.departure);
  button.onclick = () => departTo(p.departure);
  return { item: make("li", {}, button), button, bar, span: p.arrival - p.departure };
}

$("compare-go").onclick = async () => {
  const run = ++comparing;
  const list = $("departures");
  const button = $<HTMLButtonElement>("compare-go");
  const best = $<HTMLButtonElement>("best");
  const times = departures(Date.now() / 1000, dataEnd);
  const rows: ReturnType<typeof departureRow>[] = [];
  // Ohne Plan: Für diese eine Abfahrt gibt es keine Route
  const waiting = new Map<number, Plan | null>();
  let shown = 0;
  let next = 0;
  let limit = times.length;
  let failure = "";
  list.replaceChildren();
  best.hidden = true;
  button.disabled = true;

  function show() {
    // Fertige Pläne kommen durcheinander an, die Liste wächst der Reihe nach
    for (let p = waiting.get(shown); p !== undefined && shown < limit; p = waiting.get(shown)) {
      const day = dayOf(times[shown]);
      if (!shown || day !== dayOf(times[shown - 1])) list.append(make("li", { className: "day", textContent: day }));
      shown++;
      if (!p) {
        list.append(make("li", { className: "none", textContent: `${at(times[shown - 1])} keine Route gefunden` }));
        continue;
      }
      const row = departureRow(p);
      list.append(row.item);
      rows.push(row);
    }
    button.textContent = `Rechnet ${shown} von ${limit} …`;
    if (!rows.length) return;
    const high = Math.max(...rows.map((r) => r.span));
    const winner = rows.reduce((a, b) => (b.span < a.span ? b : a));
    for (const r of rows) {
      r.bar.style.width = `${(100 * r.span) / high}%`;
      r.button.classList.toggle("best", r === winner);
    }
    best.hidden = false;
    best.textContent = `Schnellste: ${onDay(Number(winner.button.dataset.time))}, ${duration(winner.span)}`;
    best.onclick = () => winner.item.scrollIntoView({ block: "nearest" });
    markDeparture();
  }

  async function work(c: Client) {
    while (run === comparing && next < limit) {
      const i = next++;
      try {
        const p = await c.plan(request(times[i], true));
        if (run !== comparing) return;
        // Wer später ablegt, kommt nie früher an: Ab hier fehlen Daten für alle weiteren
        if (p.arrival > dataEnd) limit = Math.min(limit, i);
        else waiting.set(i, p);
      } catch (e) {
        const why = String((e as Error).message ?? e);
        if (oneOff(why)) waiting.set(i, null);
        else if (i < limit) limit = i;
        failure ||= why;
      }
      if (run === comparing) show();
    }
  }
  async function help() {
    const c = new Client(play);
    try {
      // Hat die Homepage inzwischen eine neuere Vorhersage, passen die Ergebnisse nicht zusammen
      if ((await c.ready).made === forecast?.made) await work(c);
    } catch {
      // Zu wenig Speicher: Dann rechnet der erste Faden allein
    } finally {
      c.close();
    }
  }
  // Ein Kern bleibt für die Anzeige frei
  const helpers = Math.min(3, Math.max(0, (navigator.hardwareConcurrency || 2) - 2));
  await Promise.all([work(client), ...Array.from({ length: helpers }, help)]);

  button.disabled = false;
  button.textContent = "Abfahrten vergleichen";
  if (run !== comparing) return;
  show();
  button.textContent = "Neu vergleichen";
  if (!rows.length) list.replaceChildren(make("li", { className: "error", textContent: failure || `Wind, Wellen und Strom liegen gemeinsam nur bis ${onDay(dataEnd)} vor. Das reicht nicht bis zur Ankunft.` }));
};

// Route anpassen: Die Linie gehört der Crew, gerechnet werden nur ihre Abschnitte

/** Namen für Schläge, GPX und Überblick */
const named = (p: Plan | null) => p && (store.course ? { ...p, knots: store.course.points.map((k) => ({ ...k, name: k.name ?? nameAt(k) })) } : p);
const key = () => JSON.stringify([store.settings, store.zones, store.under, forecast?.made, past()?.day ?? play]);
/** Stand während des Ziehens */
let fluid: Plan | null = null;
let trying: Knot[] | null = null;
let trial = false;

async function preview(points: Knot[] | null) {
  trying = points;
  if (!points || !forecast) {
    fluid = null;
    drawTrack();
    return drawBar();
  }
  if (trial) return;
  trial = true;
  for (let done: Knot[] | null = null; trying && trying !== done; ) {
    done = trying;
    const p = await client.plan({ ...request(departure, false), points: done, fixed: true }).catch(() => null);
    if (!trying) break;
    fluid = p;
    drawTrack();
    drawBar();
  }
  trial = false;
}

function course(): Course {
  return store.course ?? fromPlan(plan!, store.points.slice(1, -1), key());
}
function commit(points: Knot[]) {
  trying = null;
  const old = course();
  store.course = { ...old, held: undefined, points };
  if (drawn()) {
    store.points = (points.length > 1 ? [points[0], points.at(-1)!] : points).map(({ lat, lon }) => ({ lat, lon }));
    return changed();
  }
  const [a, b] = [points[0], points.at(-1)!];
  // Zu einem anderen Ziel sagt der alte Wetterweg nichts
  if (!same(a, old.points[0]) || !same(b, old.points.at(-1)!)) store.course.base = null;
  if (a !== old.points[0]) {
    store.points[0] = { lat: a.lat, lon: a.lon };
    store.under = null;
  }
  if (b !== old.points.at(-1)) store.points[store.points.length - 1] = { lat: b.lat, lon: b.lon };
  changed();
}
/** „Hier entlang“: in die Strecke, die am wenigsten Umweg macht */
function through(p: Pos) {
  browse(false);
  const { points } = course();
  commit(insert(points, belongs(points, p), { lat: p.lat, lon: p.lon, mine: true }));
  if (!shape.on) setShape(true);
}

const signed = (v: number, text: string) => (v < 0 ? `−${text}` : `+${text}`);
/** Was die Änderung kostet, wenn der Vergleich noch stimmt */
function cost(p: Plan): string {
  const base = store.course?.base ?? (plan && !store.course ? course().base : null);
  if (!base || base.departure !== p.departure || base.key !== key()) return "";
  const [t, d] = [p.arrival - base.arrival, p.distance - base.distance];
  if (Math.abs(t) < 30 && Math.abs(d) < 0.05) return "So schnell wie der Wetterweg";
  return `${signed(t, duration(Math.abs(t)))}, ${signed(d, `${number(Math.abs(d), 1)} sm`)} zum Wetterweg`;
}
/** Stand der eigenen Zeichnung */
function sketch(p: Plan | null): (Node | string)[] {
  const points = trying ?? store.course!.points;
  if (!points.length) return ["Auf die Karte tippen: zuerst der Start"];
  if (points.length < 2) return ["Weiter tippen: der nächste Punkt"];
  const sm = length(points);
  return [make("b", { textContent: `${number(sm, 1)} sm` }), p ? ` Ankunft ${at(p.arrival)}` : ` ${lasts(sm)} ${pace()}`];
}
function drawBar() {
  $("shape").hidden = !shape.on;
  if (!shape.on) return;
  // Beim Ziehen zählt der alte Plan nicht mehr
  const p = fluid ?? (trying ? null : plan);
  const hint = $("shape").querySelector("p")!;
  const bad = p && blocked(p).length > 0;
  hint.classList.toggle("bad", !!bad);
  hint.replaceChildren(
    ...(bad ? [`Führt über Land oder Flach${store.zones.length ? " oder durch eine Sperrfläche" : ""}`] : drawn() ? sketch(p) : p && (fluid || edited()) ? [make("b", { textContent: `Ankunft ${at(p.arrival)}` }), ` ${cost(p)}`] : ["Zum Ausweichen die Linie ziehen"]),
  );
  $<HTMLButtonElement>("undo").disabled = !history.back;
  $<HTMLButtonElement>("redo").disabled = !history.forth;
}
function drawCourse() {
  drawBar();
  const box = $("course");
  const c = store.course;
  box.hidden = !edited();
  $("compare-line").hidden = !edited();
  if (!c || c.held) return;
  if (c.drawn) return drawSketch(box, c);
  const times = plan ? passing(plan, c.points) : [];
  const rows = c.points.map((p, i) => ({ p, i })).filter(({ p, i }) => i && i < c.points.length - 1 && (p.mine || expert()));
  const stale = c.base && c.base.departure !== departure;
  box.replaceChildren(
    make("h2", { id: "h-course", textContent: "Eure Punkte" }),
    ...(plan && cost(plan) ? [make("p", { className: "facts", textContent: cost(plan) })] : []),
    ...(stale ? [make("p", { className: "hint", textContent: `Die Linie stammt vom Wetterweg für ${onDay(c.base!.departure)}. Bei anderem Wind lohnt vielleicht „Neuen Weg suchen“.` })] : []),
    make("ol", { className: "knots" }, ...rows.map(({ p, i }) => make("li", {}, button([times[i] ? at(times[i]!) : "", nameAt(p) ?? (p.mine ? "Euer Punkt" : "Wetterweg"), expert() && !nameAt(p) ? place(p) : ""].filter(Boolean).join(" · "), () => (setShape(true), map.easeTo({ center: spot(p) }), pick(i))), button("✕", () => remove(i), { ariaLabel: "Punkt entfernen" })))),
  );
}
/** Punkte der eigenen Zeichnung mit Kurs und Strecke */
function drawSketch(box: HTMLElement, { points }: Course) {
  const own = !points.length && drive !== null;
  box.hidden = !points.length && !own;
  if (!points.length) return box.replaceChildren(button("Bei der eigenen Position beginnen", () => (here() ? append(here()!) : toast("Keine Position empfangen"))));
  const name = (p: Pos, i: number) => nameAt(p) ?? (i === 0 ? "Start" : i === points.length - 1 ? "Ziel" : `Punkt ${i}`);
  box.replaceChildren(
    make("h2", { id: "h-course", textContent: "Eure Punkte" }),
    make("ol", { className: "knots" }, ...points.map((p, i) => {
      const leg = i ? ` · ${bearing(heading(points[i - 1], p))} · ${number(miles(points[i - 1], p), 1)} sm` : "";
      return make("li", {}, button(`${name(p, i)}${leg}`, () => (setShape(true), map.easeTo({ center: spot(p) }), pick(i))), button("✕", () => remove(i), { ariaLabel: "Punkt entfernen" }));
    })),
    make("div", { className: "row" }, button("Neu zeichnen", blank)),
  );
}
function append(p: Pos) {
  browse(false);
  commit([...course().points, { lat: p.lat, lon: p.lon, mine: true }]);
  if (!shape.on) setShape(true);
}
function blank() {
  Object.assign(store, EMPTY());
  changed();
  setShape(true);
}

function remove(i: number) {
  shut();
  commit(course().points.toSpliced(i, 1));
}

/** Punkt angetippt: was man mit ihm machen kann */
function pick(i: number) {
  const { points } = course();
  const p = points[i];
  const time = plan && passing(plan, points)[i];
  const input = (value: number, axis: [string, string], limit: number, put: (v: number) => Pos) => {
    const e = make("input", { type: "text", value: degrees(value, axis), ariaLabel: limit === 90 ? "Breite" : "Länge" });
    e.onchange = () => {
      const v = coordinate(e.value, limit);
      if (v === null) return toast("So geht es: 54°23,4′ N oder 54,39");
      shut();
      commit(course().points.with(i, { ...put(v), mine: true }));
    };
    return e;
  };
  shape.pick(i);
  bubble(sheet, p, make("div", { className: "menu" },
    make("b", { textContent: nameAt(p) ?? "Wegpunkt" }),
    make("small", { textContent: `${time ? `Hier um ${at(time)}. ` : ""}Zum Verschieben ziehen.` }),
    ...(expert() ? [input(p.lat, ["N", "S"], 90, (lat) => ({ lat, lon: p.lon })), input(p.lon, ["O", "W"], 180, (lon) => ({ lat: p.lat, lon }))] : []),
    button("Punkt löschen", () => remove(i)),
    ...(nameAt(p) ? [] : [spots.remember(p)]),
  ), () => shape.pick(-1));
}

const shape = startShaping(sheet, { points: () => store.course?.points ?? (plan && !running ? course().points : []), preview: (p) => (shut(), void preview(p)), commit, select: pick, miss: (p) => drawn() && editing() && !isOpen() && append(p) });
function setShape(on: boolean) {
  if (on === shape.on || (on && !plan && !store.course)) return;
  if (on && mode !== "none") setMode("none");
  shape.toggle(on);
  // Am Handy liegt die Karte über dem Plan
  if (on) scrollTo({ top: 0 });
  shut();
  showPins();
  drawTrack();
  drawBar();
  if (plan || store.course) drawResult(failure);
}
$("undo").onclick = () => travel(history.undo());
$("redo").onclick = () => travel(history.redo());
$("shaped").onclick = () => setShape(false);

// Eigene Orte und das Menü an einer Stelle der Karte

function setEnd(i: 0 | 1, p: Pos) {
  browse(false);
  moveEnd(i ? Math.max(1, store.points.length - 1) : 0, { lat: p.lat, lon: p.lon });
  setMode("none");
}
const spots = startPlaces(
  {
    sheet,
    shelf,
    active,
    open: () => editing() && mode === "none" && !shape.held,
    uses: (p) => drawn() ? [["Als nächsten Punkt", () => append(p)]] : [...(plan && !running ? [["Hier entlang", () => through(p)] as [string, () => void]] : []), ["Hier starten", () => setEnd(0, p)], ["Hierhin", () => setEnd(1, p)]],
    changed: () => (drawPoints(), drawCourse()),
    text: (p) => `${degrees(p.lat, ["N", "S"])} ${degrees(p.lon, ["O", "W"])}`,
  },
  $("places"),
);

// Woher kommt die Route? Vom Router, von Hand oder aus den gespeicherten

const EMPTY = (): Stand => ({ points: [], course: { points: [], base: null, drawn: true }, under: null, title: null, origin: null });
/** Zwischen Wetterweg und eigener Zeichnung wechseln, ohne eines von beiden zu verlieren */
function swap() {
  const { points, course, under, title, origin } = store;
  const next: Stand = store.other ?? (drawn() ? { points: structuredClone(START), course: null, under: null, title: null, origin: null } : EMPTY());
  Object.assign(store, next, { other: { points, course, under, title, origin } });
}
function choose(draw: boolean) {
  browse(false);
  if (mode !== "none") setMode("none");
  if (drawn() !== draw) {
    setShape(false);
    plan = null;
    swap();
    changed();
    if (store.points.length > 1) overview();
  }
  if (draw && store.points.length < 2) setShape(true);
  setMode("none");
}
function browse(on: boolean) {
  if (on === browsing) return;
  if (on) {
    setMode("none");
    setShape(false);
  }
  shut();
  browsing = on;
  drawSource();
  showPins();
  drawTrack();
  spots.draw();
  library.drawMap();
  if (on) {
    glyphs.show(null, 0);
    library.fit();
  } else if (visible()) {
    drawStrip();
    setTime(now || departure);
    overview();
  }
}
function drawSource() {
  // Andere Auswahl, anderer Inhalt: am Rechner und am Pi von oben beginnen
  if (document.body.classList.contains("browsing") !== browsing || document.body.classList.contains("drawing") !== drawn()) $("panel").scrollTop = 0;
  document.body.classList.toggle("browsing", browsing);
  document.body.classList.toggle("drawing", drawn());
  const from = browsing ? "library" : drawn() ? "draw" : "search";
  document.querySelectorAll<HTMLButtonElement>("#source button").forEach((b) => (b.ariaPressed = String(b.dataset.from === from)));
  $("h-route").textContent = { library: "Welche war es?", draw: "Euer eigener Weg", search: "Wohin soll es gehen?" }[from];
}
document.querySelectorAll<HTMLButtonElement>("#source button").forEach((b) => (b.onclick = () => (b.dataset.from === "library" ? browse(true) : choose(b.dataset.from === "draw"))));

const library = startLibrary({
  sheet,
  shelf,
  shown: () => editable() && browsing,
  name: short,
  changed: () => drawKeep(),
  open(r, reverse) {
    if (drawn() !== !!r.course?.drawn) swap();
    const way = reverse ? back(r) : { points: r.points, course: r.course ?? null };
    Object.assign(store, structuredClone({ ...way, zones: r.zones, under: null, title: reverse ? null : r.name, origin: null }));
    if (!reverse) store.origin = { id: r.id, key: content() };
    plan = null;
    browse(false);
    changed();
    setMode("none");
    overview();
    toast(reverse ? "Rückweg geöffnet" : `„${r.name}“ geöffnet`, "Rückgängig", () => travel(history.undo()));
  },
});

// Speichern

function autoName() {
  const [a, b] = [store.points[0], store.points.at(-1)!].map(short);
  const name = a === b ? `Runde ${a.startsWith("vor ") ? "" : "ab "}${a}` : `${a} – ${b}`;
  return name[0].toUpperCase() + name.slice(1);
}
const routeName = () => store.under ?? store.title ?? autoName();
const content = () => `${store.title ?? autoName()} ${identity({ ...store, course: edited() })}`;
/** Der Eintrag, aus dem die Route stammt, wenn es ihn noch gibt */
const source = () => library.all().find((r) => r.id === store.origin?.id);

function drawKeep() {
  const box = $("keep");
  box.hidden = store.points.length < 2;
  if (box.hidden) return;
  const field = $<HTMLInputElement>("save-name");
  if (document.activeElement !== field) field.value = store.title ?? "";
  field.placeholder = autoName();
  const from = source();
  const same = from !== undefined && store.origin!.key === content();
  const save = $<HTMLButtonElement>("save");
  save.disabled = same;
  save.textContent = same ? "Gespeichert ✓" : from ? "Aktualisieren" : "Speichern";
  $("save-new").hidden = same || !from;
}
/** Die Route, wie sie jetzt ist, als Eintrag */
const entry = (id: string, name: string): SavedRoute => {
  const mine = edited();
  const track = plan ? [...plan.samples.map((s) => s.pos), goal()] : (store.course?.points ?? store.points);
  return { id, name, points: store.points, zones: store.zones, ...(mine ? { course: mine } : {}), shape: outline(track), distance: Math.round(10 * (plan?.distance ?? length(track))) / 10 };
};
const seconds = () => Math.round(Date.now() / 1000);
async function save(from: SavedRoute | undefined) {
  const r = { ...entry(from?.id ?? newId(), store.title ?? autoName()), saved: seconds(), ...(from?.used ? { used: from.used, trips: from.trips } : {}) };
  const key = content();
  if (!(await library.put(r, `„${r.name}“ gespeichert`))) return;
  store.origin = { id: r.id, key };
  noted();
}
/** An den Plotter gegeben: Die Route kommt von selbst zu „Meine Routen“, und dort nach oben */
async function sailed() {
  const now = { used: seconds() };
  const from = source();
  const same = from && store.origin!.key === content() ? from : library.all().find((r) => identity(r) === identity({ ...store, course: edited() }));
  const r = same ? { ...same, ...now, trips: (same.trips ?? 0) + 1 } : { ...entry(newId(), `${routeName()}${from && from.name === routeName() ? ", geändert" : ""}`), ...now, trips: 1 };
  const key = content();
  if (!(await library.put(r))) return;
  if (!from) store.origin = { id: r.id, key };
  noted();
}
function noted() {
  history.note(stand());
  keep();
  drawKeep();
}
// Schon beim Tippen, sonst fehlt der passende Knopf, bis man das Feld verlässt
$("save-name").oninput = () => {
  store.title = $<HTMLInputElement>("save-name").value.trim() || null;
  drawKeep();
};
$("save-name").onchange = noted;
$("save").onclick = () => void save(source());
$("save-new").onclick = () => void save(undefined);

// Start

drawPoints();
drawForm();
drawSource();
drawKeep();
setMode("none");
if (drawn() && store.points.length < 2) setShape(true);
when.value = local(departure);
/** Bis wann reicht die Vorhersage? */
function reach(f: ForecastIndex) {
  forecast = f;
  const end = (kind: string) => Math.max(...Object.entries(f.grids).filter(([n]) => n.startsWith(kind)).map(([, g]) => g.start + 3600 * g.hours.at(-1)!));
  forecastEnd = end("wind");
  // Fehlt eine Art ganz, steht das schon oben im Zustand
  dataEnd = Math.min(...(play ? ["wind", "waves"] : ["wind", "waves", "current"]).map(end).filter(Number.isFinite));
  $("compare-note").textContent = `Alle 30 min, solange Wind, Wellen und Strom bis zur Ankunft vorliegen (bis ${onDay(dataEnd)}).`;
}
function begin() {
  const c = client;
  c.ready.then(
  (f) => {
    if (c !== client) return;
    reach(f);
    if (isPast(play)) {
      $("status").textContent = `Wetter vom ${play.name} und den drei Tagen danach, ohne Strom. Keine Vorhersage.`;
      $("status").className = "";
      $("compare-note").textContent = `Alle 30 min, solange das geladene Wetter reicht (bis ${onDay(dataEnd)}).`;
      glyphs.refresh();
      return void calculate();
    }
    if (play) {
      $("status").textContent = `Erfundenes Wetter bis ${onDay(forecastEnd)}. Nur zum Ausprobieren.`;
      $("status").className = "";
      if (departure < play.start || departure > forecastEnd) departure = 900 * Math.ceil(Date.now() / 900_000);
      $("compare-note").textContent = `Alle 30 min, solange das erfundene Wetter reicht (bis ${onDay(dataEnd)}).`;
      glyphs.refresh();
      when.value = local(departure);
      return void calculate();
    }
    const run = f.grids.wind_near ?? f.grids.wind_far;
    $("status").textContent = "";
    glyphs.refresh();
    // Eine alte Vorhersage an Bord: lieber ihr Anfang als gar kein Plan
    if (departure > forecastEnd) departure = run.start;
    when.value = local(departure);
    calculate();
  },
  (e: Error) => {
    if (c !== client) return;
    $("status").textContent = `Laden fehlgeschlagen: ${e.message}`;
    $("status").className = "error";
    tell(trip());
  },
  );
}
begin();

// Wetter auffrischen: Die Linie bleibt, Zeiten und Segel kommen neu

let renewing = false;
async function renew(asked = false) {
  if (renewing || play || !forecast) return;
  renewing = true;
  drawWay();
  try {
    const r = await fetch("forecast/index.json", { cache: "no-cache" });
    if (!r.ok) throw new Error(`Die Vorhersage fehlt (${r.status})`);
    if ((await r.json()).made === forecast.made) {
      if (asked) toast(`Das ist schon die neueste Vorhersage, von ${onDay(forecast.made)}`);
      return;
    }
    await real.renew((f) => {
      // Wer inzwischen erfundenes Wetter ausprobiert, bekommt die neue Vorhersage beim Zurückschalten
      if (play) return;
      const passed = store.under === null && departure < Date.now() / 1000 - 3600;
      if (plan) since = { departure: plan.departure, arrival: plan.arrival };
      if (plan && !running && !store.course && store.points.length > 1) {
        store.course = { ...course(), held: forecast!.made };
        history.amend(stand());
      }
      if (passed) departure = 900 * Math.ceil(Date.now() / 900_000);
      when.value = local(departure);
      offer = null;
      reach(f);
    });
    if (play) return;
    keep();
    recompare();
    glyphs.refresh();
    void calculate();
  } catch (e) {
    // Ohne Netz unterwegs ist das normal, dann gilt das alte Wetter weiter
    if (asked) toast(`Kein neues Wetter: ${(e as Error).message}`);
  } finally {
    renewing = false;
    drawWay();
  }
}
setInterval(() => void renew(), 5 * 60_000);
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void renew());

// Vergangenes und erfundenes Wetter

/** Anderes Wetter einschalten, null = zurück zur Vorhersage */
function stage(next: Stage | null) {
  settle();
  if (isPast(play) && !isPast(next)) {
    // Die Abfahrt aus der Vergangenheit bleibt nicht stehen
    departure = 900 * Math.ceil(Date.now() / 900_000);
    when.value = local(departure);
  }
  if (store.course?.held) store.course = null;
  if (client !== real) client.close();
  play = next;
  client = play ? new Client(play) : real;
  forecast = null;
  $("invented").hidden = !next;
  $("invented").textContent = isPast(next) ? `Wetter vom ${next.name}` : "Erfundenes Wetter";
  comparing++;
  $("departures").replaceChildren();
  $("best").hidden = true;
  $("compare-go").textContent = "Abfahrten vergleichen";
  if (next && !isPast(next)) $("status").textContent = "Wetter wird erfunden …";
  drawPlay();
  begin();
}
const pretend = (on: boolean) => {
  asking++;
  stage(on ? { ...store.scenario, start: 3600 * Math.floor(Date.now() / 3_600_000), origin: store.points[0] ?? START[0] } : null);
};

/** Zählt die Wünsche: Nur der letzte gilt */
let asking = 0;
let looking = false;
/** Wetter dieses Tags holen. Bis es da ist, bleibt alles, wie es ist. Falsch, wenn das nicht ging */
async function lookBack(day: string): Promise<boolean> {
  const ask = ++asking;
  looking = true;
  drawPlay();
  try {
    const p = await recall(day, store.points.length ? store.points : START);
    if (ask !== asking) return true;
    // Die Uhrzeit der Abfahrt bleibt, der Tag wechselt
    if (local(departure).slice(0, 10) !== day) departure = midnight(day) + ((departure - midnight(local(departure).slice(0, 10))) % 86_400);
    when.value = local(departure);
    looking = false;
    stage(p);
    return true;
  } catch (e) {
    if (ask !== asking) return true;
    toast((e as Error).message);
    return false;
  } finally {
    if (ask === asking && looking) {
      looking = false;
      drawPlay();
    }
  }
}

function drawPlay() {
  const s = store.scenario;
  const apply = () => {
    keep();
    if (play && !isPast(play)) pretend(true);
    else drawPlay();
  };
  type Key = { [K in keyof Scenario]: Scenario[K] extends number ? K : never }[keyof Scenario];
  const value = (name: string, key: Key, min: number, max: number, step = 1, note = "") => {
    const i = make("input", { type: "number", min: String(min), max: String(max), step: String(step), value: String(s[key]) });
    i.onchange = () => {
      if (Number.isFinite(i.valueAsNumber)) s[key] = Math.min(max, Math.max(min, i.valueAsNumber));
      apply();
    };
    return field(name, note, i);
  };
  const kind = make("select", {}, ...Object.entries(KINDS).map(([id, k]) => new Option(k.name, id, false, id === s.kind)));
  kind.onchange = () => {
    s.kind = kind.value as Scenario["kind"];
    Object.assign(s, KINDS[s.kind].values);
    apply();
  };
  const current = make("select", {}, ...([["forecast", "wie vorhergesagt"], ["none", "keiner"], ["steady", "überall gleich"]] as const).map(([id, name]) => new Option(name, id, false, id === s.current)));
  current.onchange = () => {
    s.current = current.value as Scenario["current"];
    apply();
  };
  const last = latest(Date.now());
  const day = make("input", { type: "date", min: FIRST, max: last, value: past()?.day ?? last });
  const ago = (years: number) => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - years);
    return local(d.getTime() / 1000).slice(0, 10);
  };
  const look = () => {
    if (!day.value || day.value < FIRST || day.value > last) return toast(`Das Archiv reicht bis ${new Date(`${last}T12:00:00`).toLocaleDateString("de-DE")}`);
    void lookBack(day.value);
  };
  $("play").replaceChildren(
    ...(play ? [make("div", { className: "row" }, button("Zurück zur echten Vorhersage", () => pretend(false), { className: "main" }))] : []),
    make("h3", { textContent: "Vergangenes Wetter" }),
    make("p", { className: "hint", textContent: "Wie wäre der Törn an einem anderen Tag gelaufen? Wind und Wellen aus dem Archiv, ohne Strom. Braucht Internet." }),
    field("Tag", "", day),
    make("div", { className: "row" }, button(looking ? "Lädt …" : "Diesen Tag laden", look, { disabled: looking }), button("Heute vor einem Jahr", () => void lookBack(ago(1)), { disabled: looking })),
    make("h3", { textContent: "Erfundenes Wetter" }),
    make("div", { className: "row" }, ...(play && !isPast(play) ? [] : [button("Erfundenes Wetter einschalten", () => pretend(true))]), button("Überrasch mich", () => ((store.scenario = surprise()), keep(), pretend(true)))),
    // Die Regler gehören zum erfundenen Wetter und stehen beim Rückblick nur im Weg
    ...(past() ? [] : [
      field("Wetterlage", "", kind),
      value(s.kind === "low" ? "Stärkster Wind, kn" : "Wind, kn", "wind", 0, 45, 1, "Polare gilt von 3 bis 35 kn"),
      ...(s.kind === "low" ? [value("Kern zieht vorbei, sm", "offset", -300, 300, 10, "Vom Start aus; Norden positiv, Süden negativ")] : [value("aus, Grad", "from", 0, 360, 5)]),
      ...(s.kind === "front" ? [value("Danach, kn", "windAfter", 0, 45), value("danach aus, Grad", "fromAfter", 0, 360, 5)] : []),
      ...(s.kind === "steady" ? [] : [value("Am Start in, h", "after", -24, 72, 1, "Zieht nach Osten")]),
      value("Böen über dem Wind, %", "gust", 0, 100, 5),
      value("Wellen, m", "hs", 0, 6, 0.1, "Kommen aus der Windrichtung"),
      value("Wellenperiode, s", "tp", 1.5, 15, 0.5),
      field("Strom", "", current),
      ...(s.current === "steady" ? [value("Strom, kn", "drift", 0, 6, 0.1), value("setzt nach, Grad", "set", 0, 360, 5)] : []),
    ]),
  );
}
drawPlay();

/** Für die Planungshilfe: rechnet mit den Grenzen der Crew, ohne den Törn zu ändern */
const bench: Omit<Bench, "propose" | "now"> = {
  trip,
  here,
  field: (p, t) => client.field(p, t),
  plan: (points, t, brief) => client.plan({ ...request(t, brief), points, fixed: false, atSea: false }),
};

return {
  simplify,
  overview,
  trip,
  bench,
  ride,
  download,
  /** Zeit auf der Karte, aus der Zeitleiste im Überblick */
  setTime,
  /** Vorschlag übernehmen */
  take(points: Pos[], t: number) {
    browse(false);
    if (drawn()) swap();
    store.points = points.map(({ lat, lon }) => ({ lat, lon }));
    departure = t;
    when.value = local(t);
    store.under = null;
    reroute();
    overview();
  },
  /** Die laufende Route von hier aus ändern */
  adjust(name: string, rest: Pos[]) {
    const own = here();
    if (!own || !rest.length) return toast("Ohne eigene Position geht das nicht");
    const points = thin([own, ...rest]).map(({ lat, lon }) => ({ lat, lon }));
    browse(false);
    if (drawn()) swap();
    store.points = [points[0], points.at(-1)!];
    [store.title, store.origin] = [null, null];
    store.course = { points, base: null };
    store.under = name;
    departure = Math.floor(Date.now() / 60_000) * 60;
    when.value = local(departure);
    changed();
    overview();
    wanted = true;
  },
  field: (p: Float64Array, t: number) => client.field(p, t),
  settings: () => store.settings,
  refresh: () => Promise.all([library.refresh(), spots.refresh()]),
  /** Beim Wechsel der Ansicht: eigene Zeichnung zeigen oder wegräumen */
  toggle(on: boolean, edit = on) {
    if (!edit) setMode("none");
    if (!edit) browse(false);
    if (!edit) setShape(false);
    shut();
    showPins();
    spots.draw();
    drawTrack();
    if (on) {
      drawFences();
      drawStrip();
      setTime(now || departure);
    } else {
      setMode("none");
      sheet.set("zones", []);
      glyphs.show(null, 0);
    }
  },
};
}

export const lastPoints = () => store.points;
/** Routen aus der Zeit vor dem Abgleich übernehmen */
export async function adopt(to: Store) {
  const from = new LocalStore();
  const old = JSON.parse(localStorage.getItem(STORE) ?? "{}").saved as ({ name: string } & Route)[] | undefined;
  for (const r of old ?? []) await to.putRoute({ id: newId(), ...r });
  if (old?.length) keep();
  if (to instanceof LocalStore) return;
  for (const r of await from.routes()) {
    await to.putRoute(r);
    await from.dropRoute(r.id);
  }
  for (const p of await from.places()) {
    await to.putPlace(p);
    await from.dropPlace(p.id);
  }
}

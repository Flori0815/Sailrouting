/** Törnplaner: Punkte setzen, rechnen, Törnplan und Abfahrten zeigen */
import { simButton, simLink } from "./sim.ts";
import type { Marker } from "maplibre-gl";
import { Client } from "./client.ts";
import { $, attempt, button as knob, field, make } from "./dom.ts";
import { expert } from "./expert.ts";
import type { Glyphs, Kind } from "./glyphs.ts";
import { HARBOURS, nameOf } from "./harbours.ts";
import { area, dot, line, marker, spot, type Feature, type Sheet } from "./map.ts";
import { at, bearing, dayOf, DEFAULTS, departures, duration, gpx, GROUPS, legs, moment, number, oneOff, onDay, SAILS, type Leg } from "./plan.ts";
import type { Bench } from "./pilot.ts";
import { judge, VERDICTS, type Trip } from "./trip.ts";
import { along } from "./report.ts";
import { KINDS, SCENARIO, surprise, type Play, type Scenario } from "./weather.ts";
import { LocalStore, newId, type SavedRoute, type Store } from "./sync.ts";
import type { ForecastIndex, Plan, Pos, Request, Settings } from "./types.ts";

interface Route {
  points: Pos[];
  zones: Pos[][];
}
interface Memory extends Route {
  settings: Settings;
  scenario: Scenario;
}

const STORE = "sailrouting-obrigado";
const START: Pos[] = [{ lat: 54.391, lon: 10.194 }, { lat: 54.19, lon: 12.085 }];
const store: Memory = (() => {
  const fresh = { points: START, zones: [], settings: DEFAULTS, scenario: SCENARIO };
  try {
    const old = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    return { ...fresh, ...old, scenario: { ...SCENARIO, ...old.scenario }, settings: { ...DEFAULTS, ...old.settings, limits: { ...DEFAULTS.limits, ...old.settings?.limits } } };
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
  drive: ((name: string, points: Pos[]) => Promise<void>) | null;
}

export function startPlanner({ sheet, client: real, glyphs, store: shelf, active, editing, changed: tell, onward, here, drive }: Host) {
const map = sheet.map;
/** Rechnet mit der Vorhersage oder mit erfundenem Wetter */
let client = real;
let play: Play | null = null;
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
  const hint = mode === "zone" ? "Ecken der Fläche antippen, dann schließen." : mode === "point" ? "Auf die Karte tippen: Der Punkt kommt vor das Ziel." : store.points.length < 2 ? `Auf die Karte tippen, um ${store.points.length ? "das Ziel" : "den Start"} zu setzen.` : "";
  $("hint").textContent = hint;
  $("hint").hidden = !hint;
  $("map").classList.toggle("picking", hint !== "");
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
  if (!editing()) return;
  const p = { lat: lngLat.lat, lon: lngLat.lng };
  if (mode === "zone") {
    fence.push(p);
    drawFences();
  } else if (mode === "point" || store.points.length < 2) {
    store.points.splice(store.points.length < 2 ? store.points.length : -1, 0, p);
    changed();
    setMode("none");
  }
});

const degrees = (v: number, [plus, minus]: [string, string]) => `${Math.floor(Math.abs(v))}°${number((Math.abs(v) % 1) * 60, 1)}′ ${v < 0 ? minus : plus}`;
const place = (p: Pos) => nameOf(p) ?? `${degrees(p.lat, ["N", "S"])} ${degrees(p.lon, ["O", "W"])}`;
const label = (i: number) => (i === 0 ? "S" : i === store.points.length - 1 ? "Z" : String(i));

function drawPoints() {
  pins.forEach((p) => p.remove());
  pins = [];
  $("points").replaceChildren(
    ...store.points.map((p, i) => {
      const pin = marker(`<span class="pin">${label(i)}</span>`, { draggable: true }).setLngLat(spot(p));
      pin.on("dragend", () => {
        const { lat, lng } = pin.getLngLat();
        store.points[i] = { lat, lon: lng };
        changed();
      });
      if (active()) pin.addTo(map);
      pins.push(pin);
      const select = make("select", { ariaLabel: i === 0 ? "Start" : i === store.points.length - 1 ? "Ziel" : `Wegpunkt ${i}` });
      const known = nameOf(p);
      if (!known) select.append(new Option(`${degrees(p.lat, ["N", "S"])}  ${degrees(p.lon, ["O", "W"])}`, "", true, true));
      for (const [group, list] of HARBOURS) {
        select.append(make("optgroup", { label: group }, ...list.map(([name, lat, lon]) => new Option(name, `${lat},${lon}`, false, name === known))));
      }
      if (drive) select.append(new Option("Eigene Position", "here"));
      select.onchange = () => {
        const own = here();
        if (select.value === "here" && !own) return drawPoints();
        const [lat, lon] = select.value === "here" ? [own!.lat, own!.lon] : select.value.split(",").map(Number);
        store.points[i] = { lat, lon };
        changed();
        overview();
      };
      const remove = make("button", { type: "button", textContent: "✕", ariaLabel: "Punkt entfernen" });
      remove.onclick = () => {
        store.points.splice(i, 1);
        changed();
        setMode("none");
      };
      const role = i === 0 ? "Von" : i === store.points.length - 1 ? "Nach" : "Über";
      return make("li", {}, make("span", {}, make("b", { textContent: label(i) }), role), select, ...(store.points.length > 2 ? [remove] : []));
    }),
  );
}

$("add").onclick = () => setMode(mode === "point" ? "none" : "point");
$("zone").onclick = () => setMode(mode === "zone" ? "none" : "zone");
$("turn").onclick = () => {
  store.points.reverse();
  changed();
};

// Abfahrt

const when = $<HTMLInputElement>("departure");
const local = (t: number) => new Date(t * 1000 - new Date(t * 1000).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
when.onchange = () => {
  const t = new Date(when.value).getTime() / 1000;
  if (Number.isFinite(t)) departTo(t);
};
function departTo(t: number) {
  departure = t;
  when.value = local(t);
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
  ["Bremswirkung der Wellen", "1 = Modell, 0,5 = eher wie die Zeitsimulation", (s) => s.limits.waveDrag, (s, v) => (s.limits.waveDrag = v), 0, 1.5, 0.1],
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

// Gespeicherte Routen

async function drawSaved() {
  let list: SavedRoute[] = [];
  await attempt(shelf().routes().then((r) => (list = r)));
  $("saved").replaceChildren(
    ...list.map((r) => {
      const load = make("button", { type: "button", textContent: r.name });
      load.onclick = () => {
        store.points = structuredClone(r.points);
        store.zones = structuredClone(r.zones);
        changed();
        setMode("none");
        overview();
      };
      const remove = make("button", { type: "button", textContent: "✕", ariaLabel: `${r.name} löschen` });
      remove.onclick = async () => {
        await attempt(shelf().dropRoute(r.id));
        void drawSaved();
      };
      return make("li", {}, load, remove);
    }),
  );
}
const routeName = () => [store.points[0], store.points.at(-1)!].map(place).join(" – ");
$("save").onclick = async () => {
  if (store.points.length < 2) return;
  const field = $<HTMLInputElement>("save-name");
  if (!(await attempt(shelf().putRoute({ id: newId(), name: field.value.trim() || routeName(), points: store.points, zones: store.zones }), "Route gespeichert"))) return;
  field.value = "";
  void drawSaved();
};

// Rechnen

const request = (t: number, brief: boolean): Request => ({ points: store.points, departure: t, settings: store.settings, zones: store.zones, brief });
let running = false;
let again = false;
let failure = "";
const trip = (): Trip => ({
  name: store.points.length > 1 ? routeName() : "",
  points: store.points,
  names: store.points.map(place),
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
});
let comparing = 0;

function changed() {
  keep();
  drawPoints();
  comparing++;
  $("departures").replaceChildren();
  $("best").hidden = true;
  $("compare-go").textContent = "Abfahrten vergleichen";
  calculate();
}

async function calculate() {
  if (running) {
    again = true;
    return;
  }
  if (!forecast) return;
  $("compare").hidden = store.points.length < 2;
  if (store.points.length < 2) return show(null);
  running = true;
  tell(trip());
  $("result").hidden = false;
  $("result").replaceChildren(make("p", { className: "facts", textContent: "Route wird berechnet …" }));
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
  plan = next;
  failure = error;
  table = plan ? legs(plan) : [];
  drawResult(error);
  drawTrack();
  drawTable();
  drawStrip();
  markDeparture();
  const time = $<HTMLInputElement>("time");
  time.min = String(plan?.departure ?? departure);
  time.max = String(plan?.arrival ?? Math.max(departure + 3600, forecastEnd));
  setTime(plan?.departure ?? departure);
  tell(trip());
}

function drawResult(error: string) {
  const box = $("result");
  box.hidden = !plan && !error;
  if (!plan) return box.replaceChildren(make("p", { className: "error", textContent: `${error}.` }));
  const p = plan;
  const facts = [`${number(p.distance, 1)} sm`, p.tacks ? `${p.tacks} ${p.tacks === 1 ? "Wende" : "Wenden"}` : "", p.motorHours > 0.02 ? `${duration(p.motorHours * 3600)} Motor` : ""];
  const { level, reasons } = judge(trip(), Date.now() / 1000, play ? 0 : along(forecast?.reports ?? {}, p.samples.map((s) => s.pos)).warnings.length);
  const go = make("button", { type: "button", textContent: "Diese Route fahren", onclick: () => void ride() });
  box.replaceChildren(
    make("div", { className: "big" }, make("strong", { textContent: duration(p.arrival - p.departure) }), make("span", { textContent: `Ankunft ${onDay(p.arrival)}` })),
    make("p", { className: "facts" }, facts.filter(Boolean).join(" · "), make("br"), `Wind bis ${number(p.maxWind)} kn, Böen ${number(p.maxGust)} kn, Wellen bis ${number(p.maxHs, 1)} m`),
    make("div", { className: `verdict ${level}` }, make("b", { textContent: VERDICTS[level] }), ...reasons.slice(0, 2).map((t) => make("span", { textContent: t })), ...(reasons.length > 2 ? [make("span", { textContent: `Und ${reasons.length - 2} weitere Hinweise im Überblick.` })] : [])),
    ...(!expert() && custom() ? [make("p", { className: "hint custom", textContent: `Gerechnet mit ${custom()} aus dem Expertenmodus.` })] : []),
    make("div", { className: "row" }, make("button", { type: "button", className: "main", textContent: "Alles auf einen Blick", onclick: onward }), ...(drive && !play ? [go] : [])),
  );
}

/** Eigene Vorgaben sind ohne Expertenmodus nicht zu sehen, wirken aber weiter: dann steht es dabei */
const custom = () => [JSON.stringify(store.settings) !== JSON.stringify(DEFAULTS) ? "euren Grenzen" : "", store.zones.length ? (store.zones.length === 1 ? "einer Sperrfläche" : `${store.zones.length} Sperrflächen`) : ""].filter(Boolean).join(" und ");
/** Nach dem Umschalten des Expertenmodus: Ohne ihn darf nichts anbleiben, was man nicht mehr abschalten kann */
function simplify() {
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

const ride = () => attempt(drive!(routeName(), [...table.map((l) => l.from), goal()]));
function download() {
  if (!plan) return;
  const url = URL.createObjectURL(new Blob([gpx(plan, goal(), routeName() + (play ? " (erfundenes Wetter)" : ""))], { type: "application/gpx+xml" }));
  make("a", { href: url, download: `obrigado-${local(plan.departure).replace(/[-:]/g, "").replace("T", "-")}.gpx` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Letzter Punkt der gerechneten Route; er kann neben dem gesetzten Ziel liegen */
function goal(): Pos {
  const s = plan!.samples.at(-1)!;
  const d = (s.sog * (plan!.arrival - s.time)) / 3600 / 60;
  const a = (s.cog * Math.PI) / 180;
  return { lat: s.pos.lat + d * Math.cos(a), lon: s.pos.lon + (d * Math.sin(a)) / Math.cos((s.pos.lat * Math.PI) / 180) };
}

function drawTrack() {
  const on = plan && active() ? plan : null;
  boat.remove();
  sheet.set("rings", on && expert() ? on.isochrones.flatMap(([, lines]) => lines.map((l) => line(l))) : []);
  const features: Feature[] = [];
  if (on) {
    const all = [...on.samples.map((s) => s.pos), goal()];
    table.forEach((l, i) => {
      features.push(line(all.slice(l.first, (table[i + 1]?.first ?? all.length - 1) + 1), { kind: "leg", color: GROUPS[SAILS[l.sail].group].color, start: l.start }));
      if (i) features.push(dot(l.from, { kind: "node" }));
    });
    boat.setLngLat(spot(on.samples[0].pos)).addTo(map);
  }
  sheet.set("voyage", features);
}
map.on("click", "voyage-case", (e) => active() && mode === "none" && e.features?.[0] && setTime(e.features[0].properties.start));

function drawTable() {
  const box = $("table");
  box.hidden = !plan;
  if (!plan) return;
  const title = trip().names.join(" → ");
  const body = table.map((l, i) => {
    const wind = l.wind.map((w) => number(w));
    const row = make(
      "tr",
      { tabIndex: 0 },
      make("td", { textContent: at(l.start) }),
      make("td", {}, l.action, make("br"), make("span", { className: "sail", style: `background:${GROUPS[SAILS[l.sail].group].color}` }), SAILS[l.sail].name),
      make("td", {}, bearing(l.heading), make("br"), `${number(Math.abs(l.twa))}° ${l.twa < 0 ? "Bb" : "Stb"}`),
      make("td", {}, `${wind[0] === wind[1] ? wind[0] : wind.join("–")} kn`, make("br"), `Bö ${number(l.gust)}`),
      make("td", { textContent: number(l.distance, 1) }),
      make("td", {}, simButton(simLink(title, plan!, table, i))),
    );
    row.onclick = () => setTime(l.start, true);
    row.onkeydown = (e: KeyboardEvent) => e.key === "Enter" && e.target === row && setTime(l.start, true);
    return row;
  });
  const head = ["Zeit", "Manöver, Segel", "Kurs, Wind ein", "Wind", "sm", ""].map((t) => make("th", { textContent: t }));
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

// Start

drawPoints();
drawForm();
void drawSaved();
setMode("none");
when.value = local(departure);
function begin() {
  const c = client;
  c.ready.then(
  (f) => {
    if (c !== client) return;
    forecast = f;
    const end = (kind: string) => Math.max(...Object.entries(f.grids).filter(([n]) => n.startsWith(kind)).map(([, g]) => g.start + 3600 * g.hours.at(-1)!));
    forecastEnd = end("wind");
    // Fehlt eine Art ganz, steht das schon oben im Zustand
    dataEnd = Math.min(...(play ? ["wind", "waves"] : ["wind", "waves", "current"]).map(end).filter(Number.isFinite));
    $("compare-note").textContent = `Alle 30 min, solange Wind, Wellen und Strom bis zur Ankunft vorliegen (bis ${onDay(dataEnd)}).`;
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

// Erfundenes Wetter

function pretend(on: boolean) {
  if (client !== real) client.close();
  play = on ? { ...store.scenario, start: 3600 * Math.floor(Date.now() / 3_600_000), origin: store.points[0] ?? START[0] } : null;
  client = play ? new Client(play) : real;
  forecast = null;
  $("invented").hidden = !on;
  comparing++;
  $("departures").replaceChildren();
  $("best").hidden = true;
  $("compare-go").textContent = "Abfahrten vergleichen";
  if (on) $("status").textContent = "Wetter wird erfunden …";
  drawPlay();
  begin();
}

function drawPlay() {
  const s = store.scenario;
  const apply = () => {
    keep();
    if (play) pretend(true);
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
  $("play").replaceChildren(
    make("div", { className: "row" }, play ? knob("Zurück zur echten Vorhersage", () => pretend(false), { className: "main" }) : knob("Erfundenes Wetter einschalten", () => pretend(true), { className: "main" }), knob("Überrasch mich", () => ((store.scenario = surprise()), keep(), pretend(true)))),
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
  );
}
drawPlay();

/** Für die Planungshilfe: rechnet mit den Grenzen der Crew, ohne den Törn zu ändern */
const bench: Omit<Bench, "propose" | "now"> = {
  trip,
  here,
  field: (p, t) => client.field(p, t),
  plan: (points, t, brief) => client.plan({ ...request(t, brief), points }),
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
    store.points = points.map(({ lat, lon }) => ({ lat, lon }));
    departure = t;
    when.value = local(t);
    changed();
    overview();
  },
  field: (p: Float64Array, t: number) => client.field(p, t),
  settings: () => store.settings,
  refresh: drawSaved,
  /** Beim Wechsel der Ansicht: eigene Zeichnung zeigen oder wegräumen */
  toggle(on: boolean, edit = on) {
    if (!edit) setMode("none");
    pins.forEach((p) => (on ? p.addTo(map) : p.remove()));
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
}

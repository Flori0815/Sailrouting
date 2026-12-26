/** Törnplaner: Punkte setzen, rechnen, Törnplan und Abfahrten zeigen */
import type { Marker } from "maplibre-gl";
import type { Client } from "./client.ts";
import { $, attempt, make } from "./dom.ts";
import type { Glyphs, Kind } from "./glyphs.ts";
import { HARBOURS, nameOf } from "./harbours.ts";
import { area, dot, line, marker, spot, type Feature, type Sheet } from "./map.ts";
import { at, bearing, duration, gpx, GROUPS, legs, moment, number, onDay, SAILS, type Leg } from "./plan.ts";
import { LocalStore, newId, type SavedRoute, type Store } from "./sync.ts";
import type { ForecastIndex, Plan, Pos, Request, Settings } from "./types.ts";

interface Route {
  points: Pos[];
  zones: Pos[][];
}
interface Memory extends Route {
  settings: Settings;
}

const STORE = "sailrouting-obrigado";
const DEFAULTS: Settings = {
  limits: { heel: 25, waveDrag: 1, without: ["code0"] },
  depth: 2,
  avoidRestricted: false,
  motorBelow: 5,
  motorSpeed: 5.5,
  harbour: 1,
  maxWind: 27,
  maxHs: 2.5,
};
const START: Pos[] = [{ lat: 54.391, lon: 10.194 }, { lat: 54.19, lon: 12.085 }];
const store: Memory = (() => {
  const fresh = { points: START, zones: [], settings: DEFAULTS };
  try {
    const old = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    return { ...fresh, ...old, settings: { ...DEFAULTS, ...old.settings, limits: { ...DEFAULTS.limits, ...old.settings?.limits } } };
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
  /** Ist der Törnplaner gerade zu sehen? */
  active: () => boolean;
  /** Eigene Position, an Bord */
  here: () => Pos | null;
  /** Route zum Abfahren an den Plotter geben, nur an Bord */
  drive: ((name: string, points: Pos[]) => Promise<void>) | null;
}

export function startPlanner({ sheet, client, glyphs, store: shelf, active, here, drive }: Host) {
const map = sheet.map;
let forecast: ForecastIndex | null = null;
let forecastEnd = 0;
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
  if (!active()) return;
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
      return make("li", {}, make("b", { textContent: label(i) }), select, remove);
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
  ["Höchste Lage, Grad", "Darüber wird gerefft", (s) => s.limits.heel, (s, v) => (s.limits.heel = v), 10, 35, 1],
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
const routeName = () => [store.points[0], store.points.at(-1)!].map((p) => nameOf(p) ?? `${degrees(p.lat, ["N", "S"])} ${degrees(p.lon, ["O", "W"])}`).join(" – ");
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
let comparing = 0;

function changed() {
  keep();
  drawPoints();
  comparing++;
  $("departures").replaceChildren();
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
  table = plan ? legs(plan) : [];
  drawResult(error);
  drawTrack();
  drawTable();
  drawStrip();
  markDeparture();
  const time = $<HTMLInputElement>("time");
  time.min = String(plan?.departure ?? departure);
  time.max = String(plan?.arrival ?? Math.max(departure + 3600, forecastEnd));
  if (active()) setTime(plan?.departure ?? departure);
}

function drawResult(error: string) {
  const box = $("result");
  box.hidden = !plan && !error;
  if (!plan) return box.replaceChildren(make("p", { className: "error", textContent: `${error}.` }));
  const p = plan;
  const hours = (h: number) => duration(h * 3600);
  const facts = [`${number(p.distance, 1)} sm`, p.tacks ? `${p.tacks} ${p.tacks === 1 ? "Wende" : "Wenden"}` : "", p.gybes ? `${p.gybes} ${p.gybes === 1 ? "Halse" : "Halsen"}` : "", p.motorHours > 0.02 ? `${hours(p.motorHours)} Motor` : "", p.upwind > 0.05 ? `${number(100 * p.upwind)} % am Wind` : ""];
  const save = make("button", { type: "button", textContent: "GPX für AvNav und Plotter" });
  save.onclick = () => {
    const url = URL.createObjectURL(new Blob([gpx(p, goal(), routeName())], { type: "application/gpx+xml" }));
    make("a", { href: url, download: `obrigado-${local(p.departure).replace(/[-:]/g, "").replace("T", "-")}.gpx` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const go = make("button", { type: "button", className: "main", textContent: "Diese Route fahren" });
  go.onclick = () => void attempt(drive!(routeName(), [...table.map((l) => l.from), goal()]));
  box.replaceChildren(
    make("div", { className: "big" }, make("strong", { textContent: duration(p.arrival - p.departure) }), make("span", { textContent: `Ankunft ${onDay(p.arrival)}` })),
    make("p", { className: "facts" }, facts.filter(Boolean).join(" · "), make("br"), `Wind bis ${number(p.maxWind)} kn, Böen ${number(p.maxGust)} kn, Wellen bis ${number(p.maxHs, 1)} m, Lage bis ${number(p.maxHeel)}°`),
    ...(p.notes.length ? [make("ul", { className: "notes" }, ...p.notes.map((n) => make("li", { textContent: n })))] : []),
    make("div", { className: "row" }, ...(drive ? [go] : []), save),
  );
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
  sheet.set("rings", on ? on.isochrones.flatMap(([, lines]) => lines.map((l) => line(l))) : []);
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
  const body = table.map((l) => {
    const wind = l.wind.map((w) => number(w));
    const row = make(
      "tr",
      { tabIndex: 0 },
      make("td", { textContent: at(l.start) }),
      make("td", {}, l.action, make("br"), make("span", { className: "sail", style: `background:${GROUPS[SAILS[l.sail].group].color}` }), SAILS[l.sail].name),
      make("td", {}, bearing(l.heading), make("br"), `${number(Math.abs(l.twa))}° ${l.twa < 0 ? "Bb" : "Stb"}`),
      make("td", {}, `${wind[0] === wind[1] ? wind[0] : wind.join("–")} kn`, make("br"), `Bö ${number(l.gust)}`),
      make("td", { textContent: number(l.distance, 1) }),
    );
    row.onclick = () => setTime(l.start, true);
    row.onkeydown = (e: KeyboardEvent) => e.key === "Enter" && setTime(l.start, true);
    return row;
  });
  const head = ["Zeit", "Manöver, Segel", "Kurs, Wind ein", "Wind", "sm"].map((t) => make("th", { textContent: t }));
  box.replaceChildren(make("h2", { textContent: "Törnplan" }), make("table", {}, make("thead", {}, make("tr", {}, ...head)), make("tbody", {}, ...body)));
}

// Zeitleiste

const LAYERS: [Kind | null, string][] = [["wind", "Wind"], ["current", "Strom"], ["waves", "Wellen"], [null, "Aus"]];
let layer: Kind | null = "wind";
function drawLayers() {
  const used = [...new Set(table.map((l) => SAILS[l.sail].group))];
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
    ${grid.map((v) => `<path d="M8,${y(v)}H${wide - 8}" stroke="#e1e6eb"/>`).join("")}
    <path d="${line((s) => s.gust)}" fill="none" stroke="#6aabf1" stroke-width="1.5" stroke-dasharray="4 3"/>
    <path d="${line((s) => s.wind)}" fill="none" stroke="#1757ac" stroke-width="2"/>
    ${grid.slice(1).map((v) => `<text x="10" y="${y(v) + 11}">${number(v)} kn</text>`).join("")}
    <text x="${wide - 10}" y="11" text-anchor="end">Wind, gestrichelt Böen</text>
    ${table.map((l) => `<rect x="${x(l.start) + 0.5}" y="62" width="${Math.max(0.5, x(l.end) - x(l.start) - 1)}" height="10" fill="${GROUPS[SAILS[l.sail].group].color}"/>`).join("")}
    <path id="cursor" stroke="#16212e" stroke-width="1.5"/></svg>`;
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
    ["Segel", s.short ? "kurze Schläge" : SAILS[s.sail].name],
    ["Steuerkurs", bearing(s.heading)],
    ["Fahrt, ü. Grund", `${number(s.stw, 1)} / ${number(s.sog, 1)} kn`],
    ["Wind aus", `${bearing(s.windFrom)} ${number(s.wind)} kn`],
    ["Zum Bug", `${number(Math.abs(s.twa))}° ${s.twa < 0 ? "Bb" : "Stb"}`],
    ["Scheinbar", `${number(Math.abs(s.awa))}° ${number(s.aws)} kn`],
    ["Lage", `${number(s.heel)}°`],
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
$("compare-go").onclick = async () => {
  const run = ++comparing;
  const list = $("departures");
  const button = $<HTMLButtonElement>("compare-go");
  const first = Math.max(departure, 3600 * Math.ceil(Date.now() / 3_600_000));
  const times = Array.from({ length: 16 }, (_, i) => first + 3 * 3600 * i).filter((t) => t < forecastEnd - 3600);
  const done: Plan[] = [];
  button.disabled = true;
  for (const t of times) {
    button.textContent = `Rechnet ${done.length + 1} von ${times.length} …`;
    try {
      const p = await client.plan(request(t, true));
      if (run !== comparing) break;
      done.push(p);
    } catch {
      // Reicht die Vorhersage nicht bis zur Ankunft, dann auch für spätere Abfahrten nicht
      break;
    }
    const span = done.map((p) => p.arrival - p.departure);
    const [low, high] = [Math.min(...span), Math.max(...span)];
    list.replaceChildren(
      ...done.map((p, i) => {
        const bar = make("span", { className: "bar", style: `width:${(100 * span[i]) / high}%` });
        const extra = [`Böen ${number(p.maxGust)} kn`, `Wellen ${number(p.maxHs, 1)} m`, p.upwind > 0.05 ? `${number(100 * p.upwind)} % am Wind` : "", p.motorHours > 0.3 ? `Motor ${duration(p.motorHours * 3600)}` : ""];
        const b = make("button", { type: "button", className: span[i] === low ? "best" : "" }, onDay(p.departure), bar, duration(span[i]), make("small", { textContent: extra.filter(Boolean).join(" · ") }));
        b.dataset.time = String(p.departure);
        b.onclick = () => departTo(p.departure);
        return make("li", {}, b);
      }),
    );
    markDeparture();
  }
  button.disabled = false;
  button.textContent = "Abfahrten vergleichen";
  if (run === comparing && !done.length) list.replaceChildren(make("li", { className: "error", textContent: "Die Vorhersage reicht für keine Abfahrt." }));
};

// Start

drawPoints();
drawForm();
void drawSaved();
setMode("none");
when.value = local(departure);
client.ready.then(
  (f) => {
    forecast = f;
    const ends = ["wind_near", "wind_far"].map((n) => f.grids[n]).filter(Boolean).map((g) => g.start + 3600 * g.hours.at(-1)!);
    forecastEnd = Math.max(...ends);
    const run = f.grids.wind_near ?? f.grids.wind_far;
    const age = (Date.now() / 1000 - f.made) / 3600;
    const sources: Record<string, string> = { wind_near: "Wind (48 h)", wind_far: "Wind (5 Tage)", waves_near: "Wellen", waves_far: "Wellen (5 Tage)", current_db: "Strom Deutsche Bucht", current_wb: "Strom westliche Ostsee", current_far: "Strom außerhalb" };
    const missing = f.failed.map((n) => sources[n] ?? n);
    $("status").textContent = `DWD-Lauf ${onDay(run.start)}, reicht bis ${onDay(forecastEnd)}.${age > 12 ? ` Achtung, ${number(age)} h alt.` : ""}${missing.length ? ` Es fehlt: ${missing.join(", ")}.` : ""}`;
    if (departure > forecastEnd) departure = run.start;
    when.value = local(departure);
    calculate();
  },
  (e: Error) => {
    $("status").textContent = `Laden fehlgeschlagen: ${e.message}`;
    $("status").className = "error";
  },
);

return {
  overview,
  settings: () => store.settings,
  refresh: drawSaved,
  /** Beim Wechsel der Ansicht: eigene Zeichnung zeigen oder wegräumen */
  toggle(on: boolean) {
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

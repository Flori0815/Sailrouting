import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./style.css";
import { Client } from "./client.ts";
import { Glyphs, type Kind } from "./glyphs.ts";
import { HARBOURS, nameOf } from "./harbours.ts";
import { at, bearing, duration, gpx, GROUPS, legs, moment, number, onDay, SAILS, type Leg } from "./plan.ts";
import type { ForecastIndex, Plan, Pos, Request, Settings } from "./types.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

interface Route {
  points: Pos[];
  zones: Pos[][];
}
interface Store extends Route {
  settings: Settings;
  saved: ({ name: string } & Route)[];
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
const store: Store = (() => {
  const fresh = { points: START, zones: [], settings: DEFAULTS, saved: [] };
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

const client = new Client();
let forecast: ForecastIndex | null = null;
let forecastEnd = 0;
let plan: Plan | null = null;
let table: Leg[] = [];
let now = 0;
let departure = 900 * Math.ceil(Date.now() / 900_000);

// Karte

const map = L.map("map", { minZoom: 6, maxZoom: 17, zoomControl: false, maxBounds: [[51, 0], [59, 18]] });
L.control.zoom({ position: "topright" }).addTo(map);
L.control.scale({ imperial: false, position: "bottomright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, opacity: 0.55, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
for (const [name, bounds] of [["fnc-nl", [[51.2, 3], [53.8, 7.3]]], ["fnc-de", [[53, 3.3], [56, 14.4]]]] as [string, L.LatLngBoundsLiteral][]) {
  L.tileLayer(`https://freenauticalchart.net/${name}/{z}/{x}/{y}.png`, {
    bounds,
    minNativeZoom: 8,
    maxNativeZoom: 16,
    maxZoom: 17,
    attribution: '<a href="https://freenauticalchart.net/">freenauticalchart.net</a> (BSH), nicht zur Navigation',
  }).addTo(map);
}
const glyphs = new Glyphs((p, t) => client.field(p, t)).addTo(map);
const rings = L.layerGroup().addTo(map);
const track = L.layerGroup().addTo(map);
const fences = L.layerGroup().addTo(map);
const pins = L.layerGroup().addTo(map);
const boat = L.marker([0, 0], {
  interactive: false,
  zIndexOffset: 500,
  icon: L.divIcon({ className: "", iconSize: [30, 30], html: '<svg class="boat" viewBox="-15 -15 30 30" width="30" height="30"><path d="M0-13C6-5 6 5 4 12H-4C-6 5-6-5 0-13Z" fill="#16212e" stroke="#fff" stroke-width="2"/></svg>' }),
});
const spot = (p: Pos): [number, number] => [p.lat, p.lon];
const overview = () => map.fitBounds(L.latLngBounds((plan?.samples.map((s) => s.pos) ?? []).concat(store.points).map(spot)), { padding: [40, 40], maxZoom: 13 });
if (store.points.length) overview();
else map.setView([54.4, 10.6], 9);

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
  fences.clearLayers();
  store.zones.forEach((z, i) => {
    const shape = L.polygon(z.map(spot), { color: "#a01c1c", weight: 2, fillOpacity: 0.15 }).addTo(fences);
    const button = make("button", { type: "button", textContent: "Sperrfläche löschen" });
    button.onclick = () => {
      store.zones.splice(i, 1);
      map.closePopup();
      changed();
      drawFences();
    };
    shape.bindPopup(button);
  });
  if (fence.length) L.polyline(fence.map(spot), { color: "#a01c1c", dashArray: "5 5" }).addTo(fences);
  fence.forEach((p) => L.circleMarker(spot(p), { radius: 4, color: "#a01c1c" }).addTo(fences));
}

map.on("click", ({ latlng }) => {
  const p = { lat: latlng.lat, lon: latlng.lng };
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
  pins.clearLayers();
  $("points").replaceChildren(
    ...store.points.map((p, i) => {
      L.marker(spot(p), { draggable: true, title: "Ziehen zum Verschieben", icon: L.divIcon({ className: "", iconSize: [28, 28], html: `<span class="pin">${label(i)}</span>` }) })
        .on("dragend", (e) => {
          const { lat, lng } = (e.target as L.Marker).getLatLng();
          store.points[i] = { lat, lon: lng };
          changed();
        })
        .addTo(pins);
      const select = make("select", { ariaLabel: i === 0 ? "Start" : i === store.points.length - 1 ? "Ziel" : `Wegpunkt ${i}` });
      const known = nameOf(p);
      if (!known) select.append(new Option(`${degrees(p.lat, ["N", "S"])}  ${degrees(p.lon, ["O", "W"])}`, "", true, true));
      for (const [group, list] of HARBOURS) {
        select.append(make("optgroup", { label: group }, ...list.map(([name, lat, lon]) => new Option(name, `${lat},${lon}`, false, name === known))));
      }
      select.onchange = () => {
        const [lat, lon] = select.value.split(",").map(Number);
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

function drawSaved() {
  $("saved").replaceChildren(
    ...store.saved.map((r, i) => {
      const load = make("button", { type: "button", textContent: r.name });
      load.onclick = () => {
        store.points = structuredClone(r.points);
        store.zones = structuredClone(r.zones);
        changed();
        setMode("none");
        overview();
      };
      const remove = make("button", { type: "button", textContent: "✕", ariaLabel: `${r.name} löschen` });
      remove.onclick = () => {
        store.saved.splice(i, 1);
        keep();
        drawSaved();
      };
      return make("li", {}, load, remove);
    }),
  );
}
const routeName = () => [store.points[0], store.points.at(-1)!].map((p) => nameOf(p) ?? `${degrees(p.lat, ["N", "S"])} ${degrees(p.lon, ["O", "W"])}`).join(" – ");
$("save").onclick = () => {
  if (store.points.length < 2) return;
  const field = $<HTMLInputElement>("save-name");
  store.saved.push({ name: field.value.trim() || routeName(), points: structuredClone(store.points), zones: structuredClone(store.zones) });
  field.value = "";
  keep();
  drawSaved();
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
  setTime(plan?.departure ?? departure);
  $("dock").hidden = false;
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
  box.replaceChildren(
    make("div", { className: "big" }, make("strong", { textContent: duration(p.arrival - p.departure) }), make("span", { textContent: `Ankunft ${onDay(p.arrival)}` })),
    make("p", { className: "facts" }, facts.filter(Boolean).join(" · "), make("br"), `Wind bis ${number(p.maxWind)} kn, Böen ${number(p.maxGust)} kn, Wellen bis ${number(p.maxHs, 1)} m, Lage bis ${number(p.maxHeel)}°`),
    ...(p.notes.length ? [make("ul", { className: "notes" }, ...p.notes.map((n) => make("li", { textContent: n })))] : []),
    save,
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
  track.clearLayers();
  rings.clearLayers();
  boat.remove();
  if (!plan) return;
  for (const [time, lines] of plan.isochrones) {
    L.polyline(lines.map((l) => l.map(spot)), { color: "#6a4ce2", weight: 1.2, opacity: 0.65 }).bindTooltip(`Erreichbar bis ${onDay(time)}`, { sticky: true }).addTo(rings);
  }
  const end = goal();
  const all = [...plan.samples.map((s) => s.pos), end];
  L.polyline(all.map(spot), { color: "#fff", weight: 8, opacity: 0.9 }).addTo(track);
  table.forEach((l, i) => {
    const part = all.slice(l.first, (table[i + 1]?.first ?? all.length - 1) + 1);
    L.polyline(part.map(spot), { color: GROUPS[SAILS[l.sail].group].color, weight: 4.5 })
      .bindTooltip(`${at(l.start)}  ${SAILS[l.sail].name}, Kurs ${bearing(l.heading)}`, { sticky: true })
      .on("click", () => setTime(l.start))
      .addTo(track);
    if (i) L.circleMarker(spot(l.from), { radius: 3.5, color: "#16212e", weight: 1.5, fillColor: "#fff", fillOpacity: 1, interactive: false }).addTo(track);
  });
  boat.addTo(map);
}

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
  const wide = Math.max(300, box.clientWidth || $("map").clientWidth - 28);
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
  glyphs.show(layer, 600 * Math.round(t / 600));
  drawCursor();
  const show = (list: [string, string][]) => $("gauges").replaceChildren(...list.map(([name, value]) => make("div", {}, make("span", { textContent: name }), value)));
  if (!plan) return show([["Zeit", onDay(t)]]);
  const s = moment(plan, goal(), t);
  boat.setLatLng(spot(s.pos));
  boat.getElement()?.querySelector("svg")?.setAttribute("style", `transform:rotate(${s.heading}deg)`);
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
new ResizeObserver(() => drawStrip()).observe($("map"));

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
drawSaved();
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

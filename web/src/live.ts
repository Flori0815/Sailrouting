/** Fahrt: Lage vom Bordserver, Instrumente, AIS, Alarme */
import { expert } from "./expert.ts";
import { Popup } from "maplibre-gl";
import type { Client } from "./client.ts";
import { $, attempt, button, make, renew } from "./dom.ts";
import { circle, dot, line, marker, spot, type Feature, type Sheet } from "./map.ts";
import { ago, type Sensors } from "./origins.ts";
import { at, bearing, duration, number, onDay, SAILS } from "./plan.ts";
import { inCanal, KMH, lockAhead, type Canal } from "./canal.ts";
import type { Stop } from "./schedule.ts";
import { api } from "./sync.ts";
import { startVoyage } from "./voyage.ts";
import type { Pos, Settings, Target } from "./types.ts";

type Value = number | null;
export interface Ship {
  mmsi: number;
  pos: Pos;
  sog: Value;
  cog: Value;
  heading: Value;
  name: string | null;
  callsign: string | null;
  kind: Value;
  status: Value;
  destination: string | null;
  length: Value;
  beam: Value;
  draught: Value;
  classB: boolean;
  mark: boolean;
  age: number;
  distance: Value;
  cpa: Value;
  tcpa: Value;
  danger: boolean;
}
export interface Snapshot {
  time: number;
  gpsTime: boolean;
  values: { pos: Pos | null; depthFrom: "surface" | "keel" | "sensor" } & Record<"sog" | "cog" | "heading" | "compass" | "stw" | "depth" | "awa" | "aws" | "twa" | "tws" | "twd" | "waterTemp" | "log" | "trip", Value>;
  steer: { name: string; leg: number; count: number; target: Pos; bearing: number; distance: number; xte: number; vmg: Value; rest: number; arrival: Value } | null;
  route: { name: string; points: Pos[]; leg: number; stops: Stop[]; done: boolean } | null;
  anchor: { pos: Pos; radius: number } | null;
  anchorDistance: Value;
  mob: { pos: Pos; time: number } | null;
  ships: Ship[];
  alarms: { id: string; text: string; quiet: boolean }[];
  sensors: Sensors;
  simulation: Simulation | null;
}
export interface Simulation {
  replay: string | null;
  wind: number;
  from: number;
  speed: number;
  rate: number;
  over: boolean;
}
/** Beginn einer Aufzeichnung aus ihrem Namen, 20261226T140500Z.nmea.gz */
export const recorded = (name: string) => onDay(Date.parse(name.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z.*/, "$1-$2-$3T$4:$5:$6Z")) / 1000);
const EVENTS = { gust: "Böe", shallow: "Flach", collision: "Kollision", gps: "GPS weg" };

const DEPTH = { surface: "Wassertiefe", keel: "Unter dem Kiel", sensor: "Unter dem Geber" };
/** Farben der Zeiger in der Windrose */
const APPARENT = "#d26a00";
const TRUE = "#2f7de0";
const RAD = Math.PI / 180;
const ahead = (p: Pos, course: number, miles: number): Pos => ({ lat: p.lat + (miles * Math.cos(course * RAD)) / 60, lon: p.lon + (miles * Math.sin(course * RAD)) / 60 / Math.cos(p.lat * RAD) });
const away = (a: Pos, b: Pos) => Math.hypot(b.lat - a.lat, (b.lon - a.lon) * Math.cos(a.lat * RAD)) * 60;
const miles = (d: number) => (d < 0.2 ? `${number(d * 1852)} m` : `${number(d, d < 10 ? 2 : 1)} sm`);

export interface Host {
  sheet: Sheet;
  client: Client;
  settings: () => Settings;
  active: () => boolean;
  /** Herkunft eines Werts zeigen */
  explain: (id: string) => void;
  /** Rest der laufenden Route im Planer ändern */
  adjust: (name: string, rest: Pos[]) => void;
  /** Simulation begonnen oder beendet */
  switched: () => void;
}

export function startLive({ sheet, client, settings, active, explain, adjust, switched }: Host) {
  const map = sheet.map;
  let last: Snapshot | null = null;
  let more = false;
  let heard = 0;
  let follow = true;
  let courseUp = false;
  let past: Pos[] = [];
  let target: Target | null = null;
  let sea = { hs: 0, tp: 5, from: 0 };
  /** Böe der Vorhersage: in kn und im Verhältnis zum Wind */
  let gust = { speed: 0, factor: 1 };

  const boat = marker('<svg viewBox="-20 -20 40 40" width="44" height="44"><path d="M0-18C8-7 8 6 5.500 16H-5.500C-8 6-8-7 0-18Z" fill="#c2185b" stroke="#fff" stroke-width="2.500"/></svg>', { rotationAlignment: "map" });
  boat.getElement().style.pointerEvents = "none";

  // Verbindung

  function connect() {
    const socket = new WebSocket(new URL("api/live", location.href).href.replace(/^http/, "ws"));
    socket.onmessage = ({ data }) => {
      if (!data) return;
      last = JSON.parse(data);
      heard = performance.now();
      drawSimulation();
      draw();
    };
    socket.onclose = () => setTimeout(connect, 1500);
  }
  connect();
  // Eine eingefrorene Anzeige ist gefährlicher als eine leere
  setInterval(() => {
    if (performance.now() - heard > 4000) {
      last = null;
      draw();
    }
  }, 1000);

  const loadPast = async () => {
    try {
      past = (await api<{ points: Pos[] }>("track")).points;
      drawShapes();
    } catch {
      // Beim nächsten Mal
    }
  };
  void loadPast();
  setInterval(loadPast, 300_000);

  /** Wellen der Vorhersage an der eigenen Position, dazu die Fahrt der Polare */
  async function compare() {
    const v = last?.values;
    if (!v || v.tws === null || v.twa === null || v.tws < 3) return void (target = null);
    if (v.pos) {
      const f = await client.field(new Float64Array([v.pos.lat, v.pos.lon]), last!.time);
      if (!Number.isNaN(f[5])) sea = { hs: f[5], tp: f[6] || 5, from: f[7] };
      const wind = Math.hypot(f[0], f[1]);
      if (!Number.isNaN(f[2])) gust = { speed: f[2], factor: wind > 3 ? Math.max(1, f[2] / wind) : 1 };
    }
    const bow = v.heading ?? v.cog ?? 0;
    target = await client.target({ tws: v.tws, gust: Math.max(gust.speed, v.tws * gust.factor), twa: v.twa, hs: sea.hs, tp: sea.tp, waves: sea.from - bow, limits: settings().limits });
  }
  void client.ready.then(() => setInterval(() => active() && void compare(), 2000), () => {});

  // Simulation: ein Streifen über jeder Ansicht, solange sie läuft
  let shown = "null";
  function drawSimulation() {
    const s = last?.simulation ?? null;
    const key = JSON.stringify(s && [s.replay, s.over, expert()]);
    if (key === shown) return;
    if (!s || !shown.startsWith(`[${JSON.stringify(s.replay)}`)) {
      past = [];
      void loadPast();
      switched();
    }
    shown = key;
    const strip = $("simulation");
    strip.hidden = !s;
    if (!s) return strip.replaceChildren();
    strip.replaceChildren(
      make("b", { textContent: !s.replay ? "Simulation, nicht euer Boot" : s.over ? "Aufzeichnung zu Ende" : `Aufzeichnung von ${recorded(s.replay)}` }),
      ...(expert() && !s.replay ? Object.entries(EVENTS).map(([id, name]) => button(name, () => void attempt(api(`simulation/${id}`, "POST"), `${name} ausgelöst`))) : []),
      button("Beenden", () => void attempt(api("simulation", "DELETE"), "Wieder die Instrumente")),
    );
  }

  const voyage = startVoyage({ client, settings }, () => last);

  // Zeichnen

  function draw() {
    drawAlarms();
    if (active()) {
      drawGauges();
      drawShapes();
    }
  }

  function drawShapes() {
    const on = active();
    const p = last?.values.pos;
    const v = last?.values;
    sheet.set("past", on && past.length > 1 ? [line(p ? [...past, p] : past)] : []);
    sheet.set("anchor", last?.anchor ? [circle(last.anchor.pos, last.anchor.radius)] : []);
    const steer: Feature[] = [];
    if (on && last?.route && last.steer) {
      steer.push(line(last.route.points.slice(last.steer.leg), { kind: "rest" }), ...(p ? [line([p, last.steer.target], { kind: "now" })] : []));
    }
    if (last?.mob && p) steer.push(line([p, last.mob.pos], { kind: "mob" }));
    sheet.set("steer", steer);
    const ships = last?.ships ?? [];
    const color = (s: Ship) => (s.danger ? "danger" : s.mark ? "mark" : "ship");
    sheet.set("ships", ships.map((s) => dot(s.pos, { icon: color(s), turn: s.heading ?? s.cog ?? 0, mmsi: s.mmsi })));
    // Weg der nächsten 6 min
    const vectors = ships.filter((s) => (s.sog ?? 0) > 0.5 && s.cog !== null).map((s) => line([s.pos, ahead(s.pos, s.cog!, s.sog! / 10)], { color: s.danger ? "#d00000" : "#1b7a3d" }));
    if (p && v?.cog != null && v.sog) vectors.push(line([p, ahead(p, v.cog, v.sog / 10)], { color: "#c2185b" }));
    sheet.set("vectors", vectors);
    if (!p) return void boat.remove();
    boat.setLngLat(spot(p)).setRotation(v!.heading ?? v!.cog ?? 0).addTo(map);
    const step = past.length ? away(past[past.length - 1], p) : 0;
    // Eine neue Route beginnt in der Simulation an ihrem Anfang
    if (last?.simulation && step > 0.5) {
      past = [p];
      void loadPast();
    } else if (step > 0.02) past.push(p);
    if (on && follow) map.easeTo({ center: spot(p), bearing: courseUp ? (v!.cog ?? map.getBearing()) : 0, offset: courseUp ? [0, map.getContainer().clientHeight / 5] : [0, 0], duration: 450, easing: (t) => t });
  }

  /** Ein Wert; antippen zeigt, woher er kommt */
  function gauge(name: string, value: string, unit = "", note = "", id = "", color = "") {
    const s = last?.sensors[id];
    // Bleibt ein Wert aus, sagt die Kachel, seit wann
    const text = value === "–" && s ? `seit ${ago(s.age)} still` : note;
    return make("button", { type: "button", className: "gauge", onclick: () => id && explain(id) }, make("span", { textContent: name, style: color && `color:${color}` }), make("strong", {}, value, make("i", { textContent: unit })), ...(text ? [make("small", { textContent: text })] : []));
  }
  const show = (v: Value | undefined, digits = 1) => (v === null || v === undefined ? "–" : number(v, digits));
  const angle = (v: Value | undefined) => (v === null || v === undefined ? "–" : bearing(v));

  function drawGauges() {
    const v = last?.values;
    const s = last?.steer;
    const own = v?.stw ?? v?.sog ?? null;
    const good = target && target.speed > 0 && own !== null ? Math.round((100 * own) / target.speed) : null;
    const wind = gauge("Wahrer Wind", show(v?.tws, 0), "kn", v?.twd != null ? `aus ${bearing(v.twd)}` : "", "apparent", TRUE);
    const first = [gauge("Fahrt ü. Grund", show(v?.sog), "kn", "", "speed"), gauge(DEPTH[v?.depthFrom ?? "surface"], show(v?.depth), "m", "", "depth"), wind, gauge("Kurs ü. Grund", angle(v?.cog), "", "", "speed")];
    const rest = [
      gauge("Durchs Wasser", show(v?.stw), "kn", "", "water"),
      gauge("Bug", v?.heading != null ? bearing(v.heading) : angle(v?.compass), "", v && v.heading === null && v.compass !== null ? "Kompass" : "", "heading"),
      gauge("Scheinbar", show(v?.aws, 0), "kn", v?.awa != null ? `${number(Math.abs(v.awa))}° ${v.awa < 0 ? "Bb" : "Stb"}` : "", "apparent"),
      gauge("Wasser", show(v?.waterTemp), "°C", "", "water"),
    ];
    const lead = voyage.line();
    const arrival = voyage.arrival() ?? s?.arrival;
    const canal = v?.pos && last ? inCanal(v.pos, s?.target ?? null, v.cog, v.sog, last.time) : null;
    const lock = v?.pos && last?.route && s ? lockAhead(v.pos, last.route.points.slice(s.leg)) : undefined;
    const next = canal
      ? passage(canal, v?.sog ?? null, last!.time)
      : s
      ? make(
          "section",
          { className: "next" },
          make("small", { textContent: `Zum Wegpunkt ${s.leg + 1} von ${s.count}` }),
          make("div", {}, make("strong", { textContent: bearing(s.bearing) }), make("span", { textContent: miles(s.distance) })),
          make("p", { className: Math.abs(s.xte) > 0.1 ? "off" : "", textContent: Math.abs(s.xte) < 0.005 ? "Auf der Linie" : `${miles(Math.abs(s.xte))} neben der Linie, nach ${s.xte > 0 ? "Bb" : "Stb"} steuern` }),
          make("p", {}, "Am Ziel ", make("b", { textContent: arrival ? at(arrival) : "–" }), `, noch ${miles(s.rest)}${arrival && last && arrival > last.time ? `, ${duration(arrival - last.time)}` : ""}`),
          ...(lock ? [make("p", {}, make("b", { textContent: lock.name }), `: UKW ${lock.vhf}, ${lock.call}`)] : []),
        )
      : "";
    const advice = target?.sail ? make("p", { className: "advice" }, "Segel: ", make("b", { textContent: SAILS[target.sail]?.name ?? target.sail }), ...(expert() ? [make("br"), `Polare ${number(target.speed, 1)} kn, Lage ${number(target.heel)}°${good !== null ? `, ihr fahrt ${good}\u00a0%` : ""}`] : [])) : "";
    renew(
      $("live"),
      ...(lead ? [lead] : []),
      ...(next ? [next] : []),
      ...(canal ? [] : [rose(v?.awa ?? null, v?.aws ?? null, v?.twa ?? null)]),
      make("div", { className: "gauges" }, ...first, ...(more ? rest : [])),
      ...(advice && !canal ? [advice] : []),
      make("div", { className: "row" }, ...(expert() ? [button(more ? "Weniger Werte" : "Mehr Werte", () => ((more = !more), draw()))] : []), ...(s ? [] : [button("Törn planen", () => document.querySelector<HTMLButtonElement>("#rail [data-go=plan]")!.click())])),
      actions(),
    );
  }

  /** Im Kanal zählen Kilometer, Liegeplatz, Funk und Tagfahrzeit statt Wind und Kurs */
  function passage(c: Canal, sog: number | null, now: number) {
    const [from, end] = c.day;
    const { time } = c.next;
    const late = time !== null && time > end;
    const kmh = sog === null ? null : sog * 1.852;
    return make(
      "section",
      { className: "next" },
      make("small", { textContent: `Nord-Ostsee-Kanal, Richtung ${c.up ? "Kiel" : "Brunsbüttel"}` }),
      make("div", {}, make("strong", { textContent: `km ${number(c.km, 1)}` }), make("span", { textContent: `UKW ${c.vhf}` })),
      make("p", {}, `${c.call}. `, ...(kmh === null ? [] : [make("span", { className: kmh > KMH + 0.3 ? "off" : "", textContent: `${number(kmh, 1)} km/h, erlaubt sind ${KMH}` })])),
      make("p", {}, "Nächster Halt ", make("b", { textContent: c.next.name }), `, noch ${number(Math.abs(c.next.km - c.km), 1)} km${time ? `, ${at(time)}` : ""}. ${c.next.note}`),
      make("p", { className: now < from || late ? "off" : "", textContent: now < from ? `Fahren erst wieder ab ${at(from)}` : late ? `Zu spät: Tagfahrzeit endet um ${at(end)}` : time ? `Vor Ende der Tagfahrzeit um ${at(end)}` : `Tagfahrzeit bis ${at(end)}` }),
    );
  }

  function rose(awa: Value, aws: Value, twa: Value) {
    const box = make("div", { className: "rose" });
    const hand = (a: number, color: string, shape: string) => `<path d="${shape}" transform="rotate(${a.toFixed(0)})" fill="${color}"/>`;
    const arc = (from: number, to: number, color: string) => {
      const p = (a: number) => `${(46 * Math.sin(a * RAD)).toFixed(1)},${(-46 * Math.cos(a * RAD)).toFixed(1)}`;
      return `<path d="M${p(from)}A46,46 0 0 1 ${p(to)}" stroke="${color}" stroke-width="5" fill="none"/>`;
    };
    box.innerHTML = `<svg viewBox="-54 -54 108 108" role="img" aria-label="Wind vom Bug aus">
      <circle r="46" class="ring"/>${arc(-50, -30, "#d23c3c")}${arc(30, 50, "#1b9a4a")}
      ${[0, 90, 180, 270].map((a) => `<path d="M0-49V-43" transform="rotate(${a})" class="tick"/>`).join("")}
      ${awa === null ? "" : hand(awa, APPARENT, "M0-30L-8-50H8Z")}${twa === null ? "" : hand(twa, TRUE, "M0-21L-5-33H5Z")}
      <text y="2" font-size="22" class="big">${aws === null ? "–" : number(aws)}</text><text y="13" font-size="8" style="fill:${APPARENT}">kn scheinbar</text></svg>`;
    return box;
  }

  let sure = 0;
  function actions() {
    const list = [];
    if (last?.route) {
      if (last.steer && last.steer.leg + 1 < last.steer.count) list.push(button("Nächster Punkt", () => void attempt(api("route/next", "POST"))));
      const { name, points } = last.route;
      const next = last.steer?.leg ?? last.route.leg;
      list.push(button("Route ändern", () => adjust(name, points.slice(next))));
      list.push(button("Route beenden", () => void attempt(api("route", "DELETE"))));
    }
    if (last?.anchor) list.push(button(`Ankerwache aus${last.anchorDistance != null ? ` (${number(last.anchorDistance)} m)` : ""}`, () => void attempt(api("anchor", "DELETE"))));
    else if ((last?.values.sog ?? 9) < 1.5) for (const radius of [30, 50]) list.push(button(`Ankerwache ${radius} m`, () => void attempt(api("anchor", "PUT", { radius }))));
    if (last?.mob) list.push(button("MOB beenden", () => (performance.now() - sure < 4000 ? void attempt(api("mob", "DELETE")) : (sure = performance.now())), { className: performance.now() - sure < 4000 ? "danger" : "" }));
    return make("div", { className: "row" }, ...list);
  }

  // Alarme

  let audio: AudioContext | null = null;
  setInterval(() => {
    if (!last?.alarms.some((a) => !a.quiet)) return;
    audio ??= new AudioContext();
    const [tone, loud] = [audio.createOscillator(), audio.createGain()];
    tone.frequency.value = 880;
    loud.gain.value = 0.25;
    tone.connect(loud).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.35);
  }, 1000);
  function drawAlarms() {
    const list = last
      ? last.alarms.map((a) =>
          make("li", { className: a.quiet ? "quiet" : "" }, a.id === "mob" && last?.values.pos && last.mob ? `${a.text}: ${miles(away(last.values.pos, last.mob.pos))}` : a.text, ...(a.quiet ? [] : [button("Ton aus", () => void attempt(api(`quiet/${a.id}`, "POST")))])),
        )
      : [make("li", { textContent: "Keine Verbindung zum Bordserver" })];
    renew($("alarms"), ...list);
  }

  // Bedienung der Karte

  const controls = { follow: $("follow"), turn: $("course-up") };
  function mark() {
    controls.follow.ariaPressed = String(follow);
    controls.turn.ariaPressed = String(courseUp);
  }
  controls.follow.onclick = () => {
    follow = !follow;
    mark();
    if (follow && last?.values.pos && map.getZoom() < 11) map.jumpTo({ zoom: 13, center: spot(last.values.pos) });
    drawShapes();
  };
  controls.turn.onclick = () => {
    courseUp = !courseUp;
    follow = true;
    mark();
    drawShapes();
  };
  map.on("dragstart", () => {
    follow = false;
    mark();
  });
  let held = 0;
  const mob = $("mob");
  mob.onclick = () => {
    // Zweimal tippen: Ein Ärmel auf dem Bildschirm soll keinen Alarm auslösen
    if (performance.now() - held < 3000) {
      held = 0;
      mob.classList.remove("armed");
      return void attempt(api("mob", "POST"));
    }
    held = performance.now();
    mob.classList.add("armed");
    setTimeout(() => mob.classList.remove("armed"), 3000);
  };
  map.on("click", "ships", (e) => {
    const s = last?.ships.find((o) => o.mmsi === e.features?.[0]?.properties.mmsi);
    if (!s) return;
    const lines = [
      s.mark ? "Seezeichen" : s.classB ? "Klasse B" : "Klasse A",
      s.sog !== null ? `${number(s.sog, 1)} kn, ${s.cog !== null ? bearing(s.cog) : "–"}` : "",
      s.length ? `${s.length} × ${s.beam ?? "?"} m${s.draught ? `, Tiefgang ${number(s.draught, 1)} m` : ""}` : "",
      s.destination ? `nach ${s.destination}` : "",
      s.distance !== null ? `Abstand ${miles(s.distance)}` : "",
      s.tcpa ? `Am nächsten ${miles(s.cpa!)} in ${number(s.tcpa)} min` : "",
      s.age > 60 ? `Position ${number(s.age / 60)} min alt` : "",
    ];
    // Namen kommen über Funk und dürfen kein HTML werden
    new Popup().setLngLat(spot(s.pos)).setDOMContent(make("div", {}, make("b", { textContent: s.name ?? String(s.mmsi) }), ...lines.filter(Boolean).map((t) => make("div", { textContent: t })))).addTo(map);
  });
  mark();

  return {
    sensors: () => last?.sensors ?? {},
    here: () => last?.values.pos ?? null,
    /** Simulation oder Aufzeichnung statt der Instrumente */
    practice: () => !!last?.simulation,
    simplify() {
      if (!expert()) [more, courseUp] = [false, false];
      drawSimulation();
      mark();
      draw();
    },
    toggle(on: boolean) {
      if (on) {
        if (last?.values.pos && map.getZoom() < 9) map.jumpTo({ zoom: 13, center: spot(last.values.pos) });
      } else map.easeTo({ bearing: 0, duration: 200 });
      draw();
      drawShapes();
    },
  };
}

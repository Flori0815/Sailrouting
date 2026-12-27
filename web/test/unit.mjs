import assert from "node:assert/strict";
import { test } from "node:test";
import { bearing, departures, duration, gpx, legs, moment, oneOff, SAILS } from "../src/plan.ts";
import { flatten, invent, SCENARIO, windAt } from "../src/weather.ts";
import { readFileSync } from "node:fs";
import { simLink } from "../src/sim.ts";
import { places, run, stamp } from "../src/pilot.ts";
import { fromLink, toLink } from "../src/link.ts";
import { digest, origins } from "../src/origins.ts";
import { along, areas, passages } from "../src/report.ts";
import { blocked, judge, nights, refuges, sun } from "../src/trip.ts";
import { ahead, rows, signed, stopsOf, verdict } from "../src/schedule.ts";
import { daylight, dense, inCanal, kmOf, lockAhead, placeAt, stage, thin } from "../src/canal.ts";
import { back, identity, latest, matches, monthOf, newest, outline } from "../src/routes.ts";
import { needed } from "../src/detail.ts";
import { height, nearest, stops, words } from "../src/levels.ts";
import { belongs, coordinate, fromPlan, heading, History, hit, insert, kept, passing } from "../src/course.ts";

const sample = (over) => ({ pos: { lat: 54, lon: 10 }, time: 0, turn: true, sail: "voll", wind: 10, gust: 14, twa: 45, heading: 90, sog: 6, hs: 0.5, ...over });
const plan = {
  departure: 0,
  arrival: 7200,
  samples: [
    sample({ sail: "motor", twa: 10 }),
    sample({ time: 600, sail: "voll", pos: { lat: 54.1, lon: 10 } }),
    sample({ time: 1200, turn: false, wind: 13 }),
    sample({ time: 1800, twa: -44, heading: 180 }),
    sample({ time: 3600, twa: -44, heading: 183 }),
    sample({ time: 4200, twa: -150, heading: 280, sail: "code0" }),
    sample({ time: 5400, twa: 150, heading: 220, sail: "code0" }),
  ],
};

test("Schläge", () => {
  const l = legs(plan);
  assert.deepEqual(l.map((x) => x.action), ["Ablegen", "Groß voll, Fock", "Wende", "Groß voll, Code 0", "Halse"]);
  assert.deepEqual(l[1].wind, [10, 13]);
  assert.equal(l[2].end, 4200);
  // Alles zusammen ergibt die ganze Strecke
  assert.ok(Math.abs(l.reduce((s, x) => s + x.distance, 0) - 12) < 1e-9);
});

test("Zwischen zwei Punkten", () => {
  assert.ok(Math.abs(moment(plan, { lat: 55, lon: 11 }, 300).pos.lat - 54.05) < 1e-9);
  assert.equal(moment(plan, { lat: 55, lon: 11 }, 7200).pos.lat, 55);
});

test("GPX mit Zeiten", () => {
  const x = gpx(plan, { lat: 55, lon: 11 }, "Kiel <&> Marstal");
  assert.equal(x.match(/<rtept /g).length, 6);
  assert.match(x, /<name>Kiel &lt;&amp;&gt; Marstal<\/name>/);
  assert.match(x, /lat="55.000000" lon="11.000000"><time>1970-01-01T02:00:00.000Z/);
});

test("Formate", () => {
  assert.equal(bearing(359.7), "000°");
  assert.equal(bearing(-5), "355°");
  assert.equal(duration(3540), "59 min");
  assert.equal(duration(3599), "1 h 00");
});

test("Jede Segelstellung der Polare hat einen Namen", () => {
  const polar = JSON.parse(readFileSync(new URL("../../data/polar.json", import.meta.url)));
  assert.deepEqual(polar.sails.map((s) => s.id).filter((id) => !SAILS[id]), []);
});

test("Abfahrten alle 30 min bis zum Ende der Daten", () => {
  assert.deepEqual(departures(1801, 9000), [3600, 5400, 7200]);
  assert.deepEqual(departures(3600, 3600), []);
  assert.deepEqual(departures(9000, 3600), []);
});

const play = { ...SCENARIO, start: 0, origin: { lat: 54, lon: 10 } };
test("Erfundene Front: erst der alte, dann der neue Wind, weiter östlich später", () => {
  const s = { ...play, kind: "front", wind: 10, from: 350, windAfter: 20, fromAfter: 30, after: 6 };
  assert.deepEqual(windAt(s, 5, s.origin), { speed: 10, from: 350 });
  assert.deepEqual(windAt(s, 6, s.origin), { speed: 15, from: 10 });
  assert.deepEqual(windAt(s, 7, s.origin), { speed: 20, from: 30 });
  assert.equal(windAt(s, 7, { lat: 54, lon: 12 }).speed, 10);
});

test("Erfundenes Tief im Norden: Wind dreht beim Durchzug rechts, von Süd nach Nordwest", () => {
  const s = { ...play, kind: "low", wind: 24, after: 10, offset: 100 };
  const at = (h) => windAt(s, h, s.origin);
  assert.ok(Math.abs(at(10).speed - 24) < 0.1 && Math.abs(at(10).from - 250) < 0.1);
  assert.ok(at(0).from > 170 && at(0).from < 200 && at(20).from > 300 && at(20).from < 330);
});

test("Erfundenes Wetter im Rasterformat", () => {
  const { wind_near: w, waves_near: v } = invent({ ...play, wind: 14, from: 270, hs: 0.8 });
  const cells = w.meta.cols * w.meta.rows * w.meta.hours.length;
  assert.equal(w.data.length, 3 * cells);
  // Westwind bewegt die Luft nach Osten: 14 kn = 7,2 m/s = 29 Stufen
  assert.deepEqual([w.data[0], w.data[cells], v.data[0]], [29, 0, 16]);
  const sea = { meta: { ...w.meta, cols: 2, rows: 1, hours: [0, 1], scale: [-0.025, -0.025], delta: true }, data: Uint8Array.from([5, 0x80, 1, 0, 5, 0x80, 1, 0]) };
  const flat = flatten({ ...play, current: "steady", drift: 1, set: 180 }, sea);
  assert.deepEqual([...flat.data], [0, 0x80, 0, 0x80, 256 - 21, 0x80, 256 - 21, 0x80]);
});

// Törnvorbereitung

const H = 3600;
const settings = { limits: { heel: 25, close: 42, waveDrag: 1, without: ["code0"] }, depth: 2, avoidRestricted: false, motorBelow: 5, motorSpeed: 5.5, harbour: 1, maxWind: 27, maxHs: 2.5 };
/** Von Kiel nach Osten ab `start`, eine Stunde je Teilschritt */
const voyage = (start, hours, over = {}) => ({
  departure: start, arrival: start + hours * H, distance: 6 * hours, motorHours: 0, tacks: 0, gybes: 0, maxWind: 15, maxGust: 20, maxHs: 1, maxHeel: 18, upwind: 0, isochrones: [], notes: [],
  samples: Array.from({ length: hours }, (_, i) => sample({ time: start + i * H, pos: { lat: 54.45, lon: 10.2 + 0.17 * i }, windFrom: 270, drift: 0, set: 0, tp: 3, cog: 90 })),
  ...over,
});
const summer = Date.UTC(2026, 6, 1, 6) / 1000;
const grid = (start) => ({ west: 0, south: 0, dlon: 1, dlat: 1, cols: 1, rows: 1, start, hours: [0, 48], scale: [1], delta: false });
const trip = (plan, over = {}) => ({ name: "Kiel – Heiligenhafen", points: [{ lat: 54.45, lon: 10.2 }, { lat: 54.38, lon: 10.98 }], names: ["Kiel", "Heiligenhafen"], zones: 0, departure: plan?.departure ?? 0, settings, plan, legs: plan ? legs(plan) : [], goal: null, error: "", busy: false, forecast: { made: summer, failed: [], grids: { wind_near: grid(summer - 2 * H) } }, end: summer + 48 * H, invented: false, ...over });

test("Urteil misst an den eigenen Grenzen", () => {
  const look = (over, more) => judge(trip(voyage(summer, 5, over), more), summer);
  assert.deepEqual(look({}), { level: "fine", reasons: [] });
  assert.equal(look({ maxWind: 28, maxGust: 35 }).level, "over");
  assert.equal(look({ maxHs: 2.6 }).level, "over");
  assert.match(look({ maxGust: 30 }).reasons.join(), /Böen bis 30 kn/);
  assert.equal(look({}, { end: summer + H }).level, "look");
  assert.equal(judge(trip(voyage(summer, 5)), summer, 1).level, "look");
  assert.match(judge(trip(voyage(summer, 5)), summer + 20 * H).reasons.join(), /Windlauf ist 22 h alt/);
});

test("Sonne: Kiel am 1. Juli", () => {
  const p = voyage(Date.UTC(2026, 6, 1, 0) / 1000, 24, {});
  p.samples.forEach((s) => (s.pos = { lat: 54.32, lon: 10.14 }));
  const [rise, set] = sun(p);
  // Tageslänge zur Probe aus der Neigung der Erdachse: Deklination nach Cooper (1969), Tag 182
  const rad = Math.PI / 180;
  const tilt = 23.45 * Math.sin((360 / 365) * (284 + 182) * rad);
  const half = Math.acos((Math.sin(-0.833 * rad) - Math.sin(54.32 * rad) * Math.sin(tilt * rad)) / (Math.cos(54.32 * rad) * Math.cos(tilt * rad))) / rad / 15;
  assert.ok(rise.up && !set.up && Math.abs((set.time - rise.time) / H - 2 * half) < 0.1, `${(set.time - rise.time) / H} statt ${2 * half}`);
  // Mittags steht sie im Süden; die Zeitgleichung verschiebt das um höchstens eine Viertelstunde
  assert.ok(Math.abs((rise.time + set.time) / 2 - Date.UTC(2026, 6, 1) / 1000 - (12 - 10.14 / 15) * H) < 900);
  const [first] = nights(p);
  assert.ok(Math.abs(first[1] - rise.time) <= 600, "Dunkel endet mit dem Aufgang");
  assert.ok(rise.night < rise.time && set.night > set.time);
});

test("Häfen am Weg ohne Start und Ziel, der Reihe nach", () => {
  const list = refuges(voyage(summer, 6), [{ lat: 54.45, lon: 10.2 }]);
  assert.ok(list.length && list.every((h) => h.distance <= 10));
  assert.ok(list.every((h, i) => !i || h.time >= list[i - 1].time));
});

const REPORT = `Seewetterbericht Deutsche Nord- und Ostseekueste
herausgegeben vom Seewetterdienst Hamburg

Wetterlage:
Ein Hoch.

Vorhersage fuer Samstag:

Helgoland:
Wind: Suedwest 7.
Sicht/Wetter: Diesig.

Flensburg bis Fehmarn:
Wind: Suedwest bis Sued 4,
zunehmend 5 bis 6.
Sicht/Wetter: Gut.`;
const WARNING = `GERMAN BIGHT:
SW 7, ceasing soon.

WESTERN BALTIC:
no warning.

Flensburg bis Fehmarn:
Boeen von 7 Beaufort.


Seewetterdienst Hamburg`;
test("Seewetterbericht: nur die Gebiete am Weg, im Wortlaut", () => {
  assert.deepEqual(passages(REPORT).map((p) => [p.area, p.when]), [["Helgoland", "Samstag"], ["Flensburg bis Fehmarn", "Samstag"]]);
  const r = along({ coast: { issued: 0, text: REPORT }, warning: { issued: 0, text: WARNING } }, [{ lat: 54.5, lon: 10.3 }]);
  assert.deepEqual(r.warnings.map((p) => p.text), ["Boeen von 7 Beaufort."]);
  assert.equal(r.coast[0].text, "Wind: Suedwest bis Sued 4, zunehmend 5 bis 6.\nSicht/Wetter: Gut.");
  assert.equal(along({ warning: { issued: 0, text: WARNING } }, [{ lat: 54.17, lon: 7.9 }]).warnings[0].area, "GERMAN BIGHT");
  assert.equal(areas({ lat: 54.2, lon: 12.1 }).coast, "Oestlich Fehmarn bis Ruegen");
});

// Herkunft

const system = { version: "v1", clock: 0, status: { forecast: { good: summer, error: null, count: 0, progress: null } }, charts: { "fnc-de": { name: "fnc-de 2026-06-20" } }, forecast: { made: summer, shipped: false }, synced: false };
const known = { now: summer, system: null, sensors: null, forecast: { made: summer, failed: [], grids: { wind_near: grid(summer - 4 * H), waves_near: grid(summer - 4 * H) } }, invented: false, depths: "2026-06-20", sync: { on: false, good: null, error: null } };
test("Jede Angabe nennt Urheber, Weg, Alter", () => {
  const list = origins({ ...known, system, sensors: { position: { from: "Gateway", age: 1 }, depth: { from: "Gateway", age: 40 } } });
  assert.equal(new Set(list.map((o) => o.id)).size, list.length);
  assert.ok(list.every((o) => o.maker && o.path.length && o.now && o.note));
  const by = (id) => list.find((o) => o.id === id);
  assert.deepEqual([by("wind").age, by("wind").state, by("position").state, by("depth").state, by("ais").state, by("current").state], [4 * H, "good", "good", "bad", "off", "off"]);
  assert.equal(by("chart").state, "good");
  assert.match(by("wind").now, /Vom Pi/);
  assert.deepEqual(digest(list, true).map((d) => d.name), ["Strom", "GPS", "Karte"]);
});
test("Altes und erfundenes Wetter fällt auf", () => {
  const state = (over) => origins({ ...known, ...over }).find((o) => o.id === "wind").state;
  assert.equal(state({ now: summer + 8 * H }), "old");
  assert.equal(state({ now: summer + 30 * H }), "bad");
  assert.equal(state({ invented: true }), "bad");
  assert.match(origins({ ...known, system: { ...system, status: { forecast: { ...system.status.forecast, error: "Kein Internet" } } } })[0].now, /Kein Internet/);
});

// Vorschläge

const bench = (shown) => ({
  trip: () => trip(voyage(summer, 5)),
  here: () => null,
  now: () => summer,
  field: async (p) => new Float32Array(Array.from({ length: p.length / 2 }, () => [-10, 0, 14, 0, 0.5, 0.8, 4, 0, 1]).flat()),
  plan: async (points, t) => voyage(t, 5),
  propose: async (p) => void shown.push(p),
});
test("Werkzeuge für Claude Code: Einheiten, Häfen, Vorschlag", async () => {
  const shown = [];
  const call = (name, input) => run(bench(shown), name, input, () => {});
  const out = await call("weather", { points: [{ name: "Kühlungsborn" }], from: "2026-07-01T08:00+02:00", to: "2026-07-01T11:00+02:00", step_hours: 3 });
  // Komponenten sind die Bewegung der Luft: nach Süden, also Nordwind
  assert.match(out["Kühlungsborn"][0], /Wind aus 000° 10 kn, Böen 14, Wellen 0,8 m/);
  await assert.rejects(call("plan_route", { points: [{ name: "Atlantis" }, { name: "Marstal" }], departure: "2026-07-01T08:00+02:00" }), /Atlantis/);
  await call("propose", { title: "Früh los", points: [{ name: "Heiligenhafen" }, { lat: 54.5, lon: 10.3 }], departure: "2026-07-01T10:00+02:00", why: [], risks: [] });
  assert.equal(shown[0].departure, Date.UTC(2026, 6, 1, 8) / 1000);
  assert.throws(() => places([{ lat: 40, lon: 5 }, { name: "Marstal" }], 2, 12), /außerhalb/);
  assert.equal(Date.parse(stamp(summer)) / 1000, summer);
});

test("Abschnitt als Link für den SailSim", () => {
  const p = voyage(summer, 4);
  Object.assign(p.samples[1], { wind: 12.34, gust: 21, sail: "reff1_fock80" });
  p.samples.forEach((s) => Object.assign(s, { waveFrom: 280, sog: 6, heel: 12, stw: 6, hs: 0.5 }));
  const l = legs(p);
  const link = new URL(simLink("Kiel → Marstal", p, l, 0));
  // Raute: Die Route geht nicht an den Server
  assert.equal(link.search, "?boot=obrigado");
  const q = new URLSearchParams(link.hash.slice(1));
  assert.equal(q.get("titel"), "Kiel → Marstal");
  const rows = q.get("route").split(/_(?=\d)/).map((r) => r.split(","));
  assert.equal(rows.length, l.length);
  assert.equal(rows[1][2], "reff1_fock80");
  assert.ok(rows.every((r) => r.length === 15 && r.every((v, i) => i === 2 || (v !== "" && Number.isFinite(Number(v))))));
  assert.deepEqual([Number(rows[0][0]), rows[0][2], Number(rows[0][5])], [summer, l[0].sail, l[0].gust]);
});

test("Vorschlag als Link", () => {
  const p = { title: "Früh nach Rønne", points: [{ name: "Sassnitz", lat: 54.505, lon: 13.66 }, { name: "Punkt", lat: 55, lon: 14 }], departure: 1_800_000_000, why: ["Wind ü. 10"], risks: [] };
  const link = new URL(toLink("https://example.org/x/", p));
  assert.deepEqual(fromLink(link.hash), p);
  assert.equal(link.search, "");
  assert.equal(fromLink("#anderes"), null);
  // Ein fremder Link darf nichts außerhalb der Karte einschleusen
  assert.throws(() => fromLink(new URL(toLink("https://example.org/", { ...p, points: [{ name: "a", lat: 0, lon: 0 }, p.points[0]] })).hash));
});

test("Eine Abfahrt ohne Route beendet den Vergleich nicht", () => {
  // Der Wortlaut kommt aus dem Router: Ändert er sich dort, fällt es hier auf
  const source = ["route", "search"].map((f) => readFileSync(new URL(`../../router/src/${f}.rs`, import.meta.url), "utf8")).join();
  for (const [text, single] of [
    ["Der Strom ist auf einem Teilstück stärker als die Fahrt", true],
    ["Kein Weg zum Ziel gefunden", true],
    ["Die Suche ist zu groß geworden", true],
    ["Die Vorhersage endet vor der Ankunft", false],
    ["Für die Abfahrt gibt es keine Windvorhersage", false],
    ["Kein Seeweg mit genug Tiefe", false],
  ]) {
    assert.ok(source.includes(text), text);
    assert.equal(oneOff(text), single, text);
  }
});

test("Eigene Linie: treffen, einfügen, einordnen", () => {
  const p = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  assert.deepEqual(hit(p, { x: 95, y: 8 }, 14), { knot: 1 });
  assert.deepEqual(hit(p, { x: 50, y: 8 }, 14), { edge: 0 });
  assert.deepEqual(hit(p, { x: 92, y: 50 }, 14), { edge: 1 });
  assert.equal(hit(p, { x: 50, y: 50 }, 14), null);
  const line = [{ lat: 54, lon: 10 }, { lat: 54, lon: 11 }, { lat: 55, lon: 11 }];
  assert.equal(belongs(line, { lat: 54.1, lon: 10.5 }), 0);
  assert.equal(belongs(line, { lat: 54.5, lon: 11.2 }), 1);
  assert.deepEqual(insert(line, 0, { lat: 54.1, lon: 10.5 }).map((q) => q.lat), [54, 54.1, 54, 55]);
});

test("Vom Wetterweg zur eigenen Linie und zurück zur Suche", () => {
  const path = [{ lat: 54, lon: 10 }, { lat: 54.2, lon: 10.4 }, { lat: 54.3, lon: 10.6 }, { lat: 54.5, lon: 11 }];
  const c = fromPlan({ path, departure: 0, arrival: 3600, distance: 6 }, [path[0], { lat: 54.3001, lon: 10.6, name: "Tonne" }, path[3]], "k");
  assert.deepEqual(c.points.map((p) => !!p.mine), [false, false, true, false]);
  assert.deepEqual(kept(c.points), [path[0], { ...path[2], name: "Tonne" }, path[3]]);
});

test("Rückgängig und Wiederholen", () => {
  const h = new History({ a: 1 });
  assert.equal(h.note({ a: 1 }), false);
  h.note({ a: 2 });
  h.note({ a: 3 });
  assert.deepEqual([h.undo(), h.undo(), h.undo()], [{ a: 2 }, { a: 1 }, null]);
  assert.deepEqual(h.redo(), { a: 2 });
  h.note({ a: 9 });
  assert.equal(h.forth, false);
  assert.deepEqual(h.undo(), { a: 2 });
});

test("Koordinaten, wie man sie abliest", () => {
  const near = (t, v) => assert.ok(Math.abs(coordinate(t, 90) - v) < 1e-6, `${t}: ${coordinate(t, 90)}`);
  near("54°23,4′ N", 54.39);
  near("54 23.4", 54.39);
  near("54,39", 54.39);
  near(`10° 11' 38" E`, 10.193889);
  near("10° 11,5′ W", -10.191667);
  for (const bad of ["", "Kiel", "54 75", "99", "54.5 20", "1 2 3 4"]) assert.equal(coordinate(bad, 90), null, bad);
});

test("Eigene Punkte bleiben als Schläge erhalten, Hindernisse werden genannt", () => {
  const at = (lat, time, over = {}) => sample({ pos: { lat, lon: 10 }, time, turn: false, flags: 0, ...over });
  // Der Router gibt Koordinaten manchmal um die letzte Stelle verschoben zurück
  assert.notEqual(54.1 + 7.2e-15, 54.1);
  const samples = [at(54, 0, { knot: true }), at(54.05, 600, { flags: 1 }), at(54.1, 1200, { knot: true, flags: 1 }), at(54.15, 1800), at(54.2, 2400, { flags: 1 })];
  const p = { ...plan, arrival: 3000, samples, knots: [{ lat: 54, lon: 10 }, { lat: 54.1 + 7.2e-15, lon: 10, name: "Tonne 5" }, { lat: 54.3, lon: 10 }] };
  assert.deepEqual(legs(p).map((l) => l.action), ["Ablegen", "Kursänderung bei Tonne 5"]);
  assert.deepEqual(legs({ ...p, knots: undefined }).length, 1);
  assert.deepEqual(passing(p, p.knots), [0, 1200, 3000]);
  assert.deepEqual(blocked(p), [[600, 1800], [2400, 3000]]);
});

test("Routen wiederfinden", () => {
  const p = [{ lat: 54.4, lon: 10.2 }, { lat: 55.1, lon: 14.7 }];
  const july = Date.UTC(2026, 6, 12, 12) / 1000;
  const list = [{ id: "a", name: "Früher", points: p, zones: [] }, { id: "b", name: "Außen herum", points: p, zones: [], saved: july - 9e6, used: july }, { id: "c", name: "Neu", points: p, zones: [], saved: july + 9e6 }];
  assert.deepEqual(newest(list).map((r) => r.id), ["c", "b", "a"]);
  assert.deepEqual([monthOf(list[0]), monthOf(list[1]), latest(list[0])], ["Früher", "Juli 2026", 0]);
  const names = ["Kiel, Friedrichsort", "Rønne, Bornholm"];
  for (const q of ["", "aussen".replace("ss", "ß"), "ronne", "JULI kiel", "bornholm außen"]) assert.ok(matches(list[1], q, names), q);
  for (const q of ["august", "kiel marstal"]) assert.ok(!matches(list[1], q, names), q);
  assert.equal(identity(list[0]), identity({ ...list[1], points: [{ lat: 54.400001, lon: 10.2 }, p[1]] }));
  assert.notEqual(identity(list[0]), identity({ ...list[0], course: { points: p, base: null, drawn: true } }));
  assert.equal(outline(Array.from({ length: 1000 }, (_, i) => ({ lat: i, lon: 0 }))).at(-1).lat, 999);
  assert.ok(outline(Array.from({ length: 1000 }, () => p[0])).length <= 100);
});

test("Rückweg: gezeichnet dieselbe Linie, beim Wetterweg nur die eigenen Punkte", () => {
  const [a, b, c, d] = [54, 54.1, 54.2, 54.3].map((lat) => ({ lat, lon: 10 }));
  const drawn = back({ points: [a, d], course: { points: [a, b, d], base: null, drawn: true } });
  assert.deepEqual([drawn.points, drawn.course.points], [[d, a], [d, b, a]]);
  assert.deepEqual(back({ points: [a, d], course: { points: [a, b, { ...c, mine: true }, d], base: null } }), { points: [d, c, a], course: null });
  assert.ok(Math.abs(heading(a, d)) < 1e-9 && Math.abs(heading({ lat: 54, lon: 11 }, a) - 270) < 1e-9);
});

test("Feine Raster nur, wo jemand fährt", () => {
  const box = { west: 8.3, south: 53.85, dlon: 0.0014, dlat: 0.00083, cols: 320, rows: 228 };
  const grids = { current_db: { ...box, west: 6, south: 53, cols: 3000, rows: 4000 }, current_elbe_1: { ...box, detail: "Elbmündung" } };
  assert.deepEqual(needed(grids, [54.17, 7.9, 53.88, 8.71]), ["current_elbe_1"]);
  assert.deepEqual(needed(grids, [54.4, 10.2, 54.1, 12.1]), []);
  // Übersicht: ein einzelner Pfeil in der Mündung lädt noch nichts
  assert.deepEqual(needed(grids, [54.5, 7, 53.9, 8.5, 54, 11], 2), []);
  assert.deepEqual(needed(grids, [53.9, 8.4, 53.9, 8.5, 53.95, 8.5], 2), ["current_elbe_1"]);
});

test("Wasserstand", () => {
  const H = 3600;
  const curve = { id: "kiel", name: "Kiel", area: "Kieler Bucht", lat: 54.37, lon: 10.16, start: 0, step: 1800, cm: [-40, -30, null, 0, 10], measured: [1800, -30] };
  assert.equal(height(curve, 900).cm, -35);
  assert.equal(height(curve, 900).from, "gemessen");
  assert.equal(height(curve, 6300).from, "Vorhersage");
  // Löcher und die Zeit danach bleiben leer
  assert.equal(height(curve, 2700), null);
  assert.equal(height(curve, 3 * H), null);
  const tide = { id: "cranz", name: "Cranz", area: "Elbe", lat: 53.54, lon: 9.79, tides: [[0, "NW", 40, 1], [6 * H, "HW", 440, 1], [12 * H, "NW", 40, 0], [24 * H, "NW", 50, 0]] };
  assert.ok(Math.abs(height(tide, 3 * H).cm - 240) < 1e-9 && height(tide, 3 * H).trend > 90);
  assert.equal(height(tide, 9 * H).from, "nur Tide");
  // Ein Hochwasser fehlt: keine erfundene Welle
  assert.equal(height(tide, 18 * H), null);
  assert.deepEqual([words(-55), words(120), words(3)], ["0,6 m flacher", "1,2 m tiefer", "wie in der Karte"]);
  const l = { made: 0, texts: {}, gauges: [tide, curve] };
  assert.equal(nearest(l, { lat: 54.4, lon: 10.2 }).gauge.id, "kiel");
  const [a, b] = stops(l, { names: ["Kiel", "Bornholm"], points: [{ lat: 54.4, lon: 10.2 }, { lat: 55.1, lon: 14.7 }], plan: { departure: 900, arrival: 6000, samples: [] } });
  assert.deepEqual([a.gauge.id, a.height.cm, b.gauge, b.height], ["kiel", -35, null, null]);
});

test("Fahrplan: geplant, gefahren, erwartet", () => {
  const p = [10, 10.1, 10.2, 10.3].map((lon) => ({ lat: 54.5, lon }));
  const sample = (i, time, sail, gust = 15) => ({ pos: p[i], time, sail, gust, knot: true, twa: 90, heading: 90 });
  const plan = { departure: 1000, arrival: 4000, path: p, samples: [sample(0, 1000, "voll"), sample(1, 2000, "reff1"), sample(2, 3000, "reff1")] };
  const stops = stopsOf(plan, p);
  assert.deepEqual(stops.map((s) => [s.due, s.sail, s.real]), [[1000, null, null], [2000, "voll", null], [3000, "reff1", null], [4000, "reff1", null]]);
  assert.deepEqual(stopsOf(null, p).map((s) => s.due), [null, null, null, null]);

  // Auf dem zweiten Abschnitt, neu gerechnet ab der eigenen Position
  [stops[0].real, stops[1].real] = [1300, 2500];
  const own = { lat: 54.5, lon: 10.15 };
  const rest = [own, p[2], p[3]];
  const now = { departure: 3000, arrival: 4900, path: rest, samples: [{ ...sample(0, 3000, "reff2_fock60", 30), pos: own }, sample(2, 3600, "reff1")] };
  const list = rows(stops, 2, ahead(now, rest));
  assert.deepEqual(list.map((r) => [r.state, r.time, r.late]), [["done", 1300, 300], ["done", 2500, 500], ["now", 3600, 600], ["next", 4900, 900]]);
  assert.deepEqual([list[2].sail, list[2].planned, list[2].gust], ["reff2_fock60", "reff1", 30]);
  // Ohne Vorhersage bleiben die gefahrenen Zeiten
  assert.deepEqual(rows(stops, 2, []).map((r) => r.time), [1300, 2500, null, null]);
  assert.deepEqual([verdict(900), verdict(-900), verdict(100), signed(900), signed(-900), signed(20)], ["15 min hinter Plan", "15 min vor Plan", "Im Plan", "+15 min", "−15 min", "±0"]);
});

test("Nord-Ostsee-Kanal: Kilometer, Linie, Stand", () => {
  const [rendsburg, elbe, foerde] = [{ lat: 54.3143, lon: 9.7129 }, { lat: 53.878, lon: 8.715 }, { lat: 54.425, lon: 10.182 }];
  assert.equal(Math.round(kmOf(rendsburg)), 66);
  assert.deepEqual([kmOf(elbe), kmOf(foerde), kmOf({ lat: 53.8862, lon: 9.1347 })], [null, null, null]);
  assert.equal(placeAt({ lat: 53.8862, lon: 9.1347 }), "Schleuse Brunsbüttel");

  // Zwischen zwei Punkten im Kanal folgt die Linie den Marken, in beiden Richtungen; auf See bleibt sie gerade
  const west = { lat: 54.0537, lon: 9.3075 };
  const line = dense([west, rendsburg]);
  assert.deepEqual([line.length, Math.round(kmOf(line[1])), line.at(-1)], [44, 24, rendsburg]);
  assert.ok(dense([rendsburg, west]).map(kmOf).every((k, i, all) => !i || k < all[i - 1]));
  assert.equal(dense([elbe, { lat: 54.17, lon: 7.905 }]).length, 2);
  // Beim Ändern stören die Marken, Liegeplätze und Enden bleiben
  assert.equal(thin(line).length, 2);

  // Dezember: 07:30 bis 17:00 MEZ. Sommerzeit: 03:30 bis 23:00 Uhr, das sind 02:30 bis 22:00 MEZ
  const utc = (s) => Date.parse(s + ":00Z") / 1000;
  assert.deepEqual(daylight(utc("2026-12-27T12:00")), [utc("2026-12-27T06:30"), utc("2026-12-27T16:00")]);
  assert.deepEqual(daylight(utc("2026-12-27T17:00")), [utc("2026-12-28T06:30"), utc("2026-12-28T16:00")]);
  assert.deepEqual(daylight(utc("2026-07-01T12:00")), [utc("2026-07-01T01:30"), utc("2026-07-01T21:00")]);

  const now = utc("2026-12-27T12:00");
  const east = inCanal(rendsburg, foerde, 0, 5.4, now);
  assert.deepEqual([east.up, east.vhf, east.next.name], [true, 3, "Borgstedter See"]);
  assert.ok(Math.abs(east.next.time - now - (4 / 1.852 / 5.4) * 3600) < 60);
  assert.deepEqual([inCanal(west, elbe, null, 0, now).next, inCanal(west, null, 30, 5, now).vhf], [{ km: 20.7, name: "Weiche Dückerswisch", note: "Nordseite, bis 2,40 m Tiefgang", time: null }, 2]);
  assert.equal(inCanal(elbe, foerde, 0, 5, now), null);
  assert.deepEqual([lockAhead({ lat: 53.885, lon: 9.1 }, line)?.vhf, lockAhead({ lat: 53.885, lon: 9.1 }, [elbe])], [13, undefined]);

  // Abschnitte im Törnplan
  const s = (pos, time, flags) => ({ pos, time, flags, sail: "motor", sog: flags & 128 ? 0 : 5.5, wind: 0, gust: 0, hs: 0, twa: 0, heading: 0, knot: true, turn: true });
  const gate = { lat: 53.8862, lon: 9.1347 };
  const plan = { departure: 0, arrival: 5 * 3600, path: [gate, rendsburg], samples: [s(gate, 0, 192), s(gate, 3600, 192), s({ lat: 53.8936, lon: 9.1446 }, 7200, 64), s(west, 10800, 64), s(rendsburg, 14400, 0)] };
  assert.deepEqual(legs(plan).map((l) => [l.action, l.canal]), [["Warten vor der Schleuse Brunsbüttel", true], ["Schleuse Brunsbüttel", true], ["Kanal unter Motor", true], ["Weiter auf See", false]]);
  assert.equal(stage(plan, 4), undefined);
});

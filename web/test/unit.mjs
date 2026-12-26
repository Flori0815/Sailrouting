import assert from "node:assert/strict";
import { test } from "node:test";
import { bearing, departures, duration, gpx, legs, moment, oneOff, SAILS } from "../src/plan.ts";
import { flatten, invent, SCENARIO, windAt } from "../src/weather.ts";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { answer, connect, converse, letter, models, places, stamp, TOOLS } from "../src/pilot.ts";
import { fromLink, toLink } from "../src/link.ts";
import { digest, origins } from "../src/origins.ts";
import { along, areas, passages } from "../src/report.ts";
import { judge, nights, refuges, sun } from "../src/trip.ts";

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

// Planungshilfe

const bench = (shown) => ({
  trip: () => trip(voyage(summer, 5)),
  here: () => null,
  now: () => summer,
  field: async (p) => new Float32Array(Array.from({ length: p.length / 2 }, () => [-10, 0, 14, 0, 0.5, 0.8, 4, 0, 1]).flat()),
  plan: async (points, t) => voyage(t, 5),
  propose: async (p) => void shown.push(p),
});
async function serve(handle) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push({ url: req.url, headers: req.headers, body: body && JSON.parse(body) });
      const [status, out] = handle(seen.length, seen.at(-1));
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(out));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() };
}
const offer = { title: "Früh los", points: [{ name: "Heiligenhafen" }, { lat: 54.5, lon: 10.3 }], departure: "2026-07-01T10:00+02:00", why: ["Wenig Wind"], risks: ["Wasserstand"] };

test("Claude: Werkzeuge, Fehler zurückmelden, Verlauf nur anhängen", async () => {
  const thought = { type: "thinking", thinking: "", signature: "abc" };
  const use = (id, name, input) => ({ type: "tool_use", id, name, input });
  const message = (stop_reason, ...content) => [200, { id: "m", type: "message", role: "assistant", model: "claude-opus-5-6", content, stop_reason, usage: { input_tokens: 1, output_tokens: 1 } }];
  const s = await serve((n) => (n === 1 ? message("tool_use", thought, use("a", "weather", { points: [{ name: "Kühlungsborn" }], from: "2026-07-01T08:00+02:00", to: "2026-07-01T11:00+02:00", step_hours: 3 }), use("b", "plan_route", { points: [{ name: "Atlantis" }, { name: "Heiligenhafen" }], departure: "2026-07-01T08:00+02:00" })) : n === 2 ? message("tool_use", use("c", "propose", offer)) : message("end_turn", { type: "text", text: "Fahrt früh." })));
  const [shown, said] = [[], []];
  const text = await converse(await connect({ provider: "claude", model: "claude-opus-5-6", base: s.base, key: "k" }), "Wann?", bench(shown), (t) => said.push(t), new AbortController().signal);
  s.close();
  assert.equal(text, "Fahrt früh.");
  assert.equal(shown[0].departure, Date.UTC(2026, 6, 1, 8) / 1000);
  const [first, second, third] = s.seen.map((r) => r.body);
  assert.match(s.seen[0].url, /^\/v1\/messages/);
  assert.equal(s.seen[0].headers.authorization, "Bearer k");
  assert.equal(first.tools.length, TOOLS.length);
  assert.deepEqual(second.messages[0], first.messages[0]);
  assert.deepEqual(second.messages[1].content[0], thought);
  const [weather, wrong] = second.messages[2].content;
  // Komponenten sind die Bewegung der Luft: nach Süden, also Nordwind
  assert.match(weather.content, /Wind aus 000° 10 kn, Böen 14, Wellen 0,8 m/);
  assert.ok(wrong.is_error && /Atlantis/.test(wrong.content));
  assert.deepEqual(third.messages.slice(0, 3), second.messages);
  assert.equal(said.length, 2);
});

test("Claude: springt ein Ersatzmodell ein, bleiben nur Texte von vorher", async () => {
  const seam = { type: "fallback", from: { model: "a" }, to: { model: "b" } };
  const s = await serve((n) => [200, { id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: n === 1 ? [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: "A" }, { type: "tool_use", id: "z", name: "weather", input: {} }, seam, { type: "text", text: "B" }] : [{ type: "text", text: "C" }] }]);
  const v = await connect({ provider: "claude", model: "claude-opus-5-6", base: s.base, key: "k" });
  const { signal } = new AbortController();
  await v.say("1", signal);
  await v.say("2", signal);
  s.close();
  assert.deepEqual(s.seen[1].body.messages[1].content.map((b) => b.type), ["text", "fallback", "text"]);
});

test("Gemini: Signaturen gehen unverändert zurück", async () => {
  const call = { role: "model", parts: [{ functionCall: { name: "propose", args: offer }, thoughtSignature: "sig" }] };
  const s = await serve((n) => [200, { candidates: [{ finishReason: "STOP", content: n === 1 ? call : { role: "model", parts: [{ text: "denkt", thought: true }, { text: "Gern." }] } }] }]);
  const shown = [];
  const text = await converse(await connect({ provider: "gemini", model: "gemini-pro-latest", base: s.base, key: "k" }), "Wann?", bench(shown), () => {}, new AbortController().signal);
  s.close();
  assert.equal(text, "Gern.");
  assert.equal(shown.length, 1);
  assert.equal(s.seen[0].url, "/v1beta/models/gemini-pro-latest:generateContent");
  assert.equal(s.seen[0].headers["x-goog-api-key"], "k");
  assert.deepEqual(s.seen[1].body.contents[1], call);
  assert.equal(s.seen[1].body.contents[2].parts[0].functionResponse.name, "propose");
});

test("Falscher Schlüssel wird verständlich gemeldet", async () => {
  const s = await serve(() => [401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }]);
  for (const provider of ["claude", "gemini"]) await assert.rejects(models({ provider, model: "", base: s.base, key: "k" }), /Der Schlüssel stimmt nicht/);
  s.close();
});

test("Ohne Schlüssel: Auftrag hinaus, Antwort herein", async () => {
  const t = await letter(bench([]), "Nach Marstal");
  assert.match(t, /Wunsch der Crew: Nach Marstal/);
  assert.match(t, /Wind aus 000° 10 kn/);
  const p = answer(`Gern {so}:\n\`\`\`json\n${JSON.stringify(offer, null, 1)}\n\`\`\`\nGute Fahrt!`);
  assert.equal(p.points[0].name, "Heiligenhafen");
  assert.throws(() => answer("Leider nicht"), /kein Vorschlag/);
  assert.throws(() => places([{ lat: 40, lon: 5 }, { name: "Marstal" }], 2, 12), /außerhalb/);
  assert.equal(Date.parse(stamp(summer)) / 1000, summer);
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

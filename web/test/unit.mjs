import assert from "node:assert/strict";
import { test } from "node:test";
import { bearing, departures, duration, gpx, legs, moment, SAILS } from "../src/plan.ts";
import { flatten, invent, SCENARIO, windAt } from "../src/weather.ts";
import { readFileSync } from "node:fs";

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

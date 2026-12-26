import assert from "node:assert/strict";
import { test } from "node:test";
import { bearing, duration, gpx, legs, moment, SAILS } from "../src/plan.ts";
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

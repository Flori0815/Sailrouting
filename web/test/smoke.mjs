/**
 * Bedient die gebaute Seite im Browser. Braucht `npm run build` und Playwright.
 *   node test/smoke.mjs [ordner für Bilder]     BASE=https://… prüft eine veröffentlichte Seite
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { preview } from "vite";

const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");
const shots = process.argv[2];
const server = process.env.BASE ? null : await preview({ root: resolve(import.meta.dirname, ".."), preview: { port: 4311, host: "127.0.0.1" }, logLevel: "error" });
const base = process.env.BASE ?? server.resolvedUrls.local[0];
const browser = await chromium.launch();
const cache = new Map();
const curl = promisify(execFile);

async function open(options) {
  const context = await browser.newContext({ locale: "de-DE", timezoneId: "Europe/Berlin", ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/ERR_FAILED|404|204/.test(m.text()) && errors.push(m.text()));
  // Fremde Kacheln nur für Bilder laden (TILES=1), sonst bleibt die Karte leer
  await page.route(/freenauticalchart|openstreetmap/, async (route) => {
    const url = route.request().url();
    if (!process.env.TILES || url.includes("openstreetmap")) return route.abort();
    if (!cache.has(url)) cache.set(url, curl("curl", ["-s", "-m", "10", url], { maxBuffer: 1e7, encoding: "buffer" }).then((r) => r.stdout, () => ""));
    const body = await cache.get(url);
    return body.length ? route.fulfill({ body, contentType: "image/png" }) : route.abort();
  });
  await page.goto(base);
  await page.waitForSelector("#result strong", { timeout: 60_000 });
  return { page, errors, context };
}
const picture = async (page, name) => {
  if (!shots) return;
  await page.waitForTimeout(process.env.TILES ? 2500 : 300);
  await page.screenshot({ path: `${shots}/${name}.png` });
};

const say = (t) => process.env.LOG && console.log(t);
async function desktop() {
  const { page, errors, context } = await open({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: shots ? 2 : 1 });
  assert.match(await page.textContent("#origins"), /Wetter\s*\d+ (min|h)/);
  // Woher kommt das: Urheber, Weg und Alter
  await page.click("#origins");
  await page.locator("#sheet summary", { hasText: "Wind und Böen" }).click();
  assert.match(await page.locator("#sheet details[open]").innerText(), /DWD und BSH.*GitHub, alle 3 h.*Deutscher Wetterdienst, ICON-D2.*Rechenlauf/s);
  await picture(page, "herkunft");
  await page.click("#sheet >> text=Schließen");
  // Erste Ebene: nur das Nötige, dann der Expertenmodus
  for (const id of ["#add", "#settings", "#fences", "#invent", "#table", "#layers"]) assert.equal(await page.locator(id).isVisible(), false, id);
  assert.equal(await page.locator("input[type=password], textarea").count(), 0);
  assert.match(await page.innerText("#result .scale"), /um \d\d:\d\d|wenig Lage/);
  await picture(page, "einfach");
  await page.locator("#mode label").click();
  assert.ok((await page.locator("#table tbody tr").count()) > 2);
  assert.equal(await page.locator("#rail [data-go=drive]").isVisible(), false, "Fahrt gibt es nur an Bord");
  await picture(page, "start");

  const before = await page.textContent("#gauges");
  await page.locator("#time").focus();
  await page.keyboard.press("PageUp");
  await page.waitForTimeout(100);
  assert.notEqual(await page.textContent("#gauges"), before);

  say("Zeit");
  // Code 0 an Bord ändert den Plan
  const start = await page.locator("#points select").nth(1);
  await page.click("#settings summary");
  await page.getByLabel(/Code 0 an Bord/).check();
  await page.waitForSelector("#result strong");
  await page.getByLabel(/Code 0 an Bord/).uncheck();
  await start.selectOption({ label: "Travemünde" });
  await page.waitForFunction(() => document.querySelector("#result")?.textContent?.includes("Ankunft"), null, { timeout: 60_000 });

  say("Ziel");
  // Überblick: alles auf einer Seite, Haken bleiben
  await page.click("text=Alles auf einen Blick");
  // Skala und Tiefe für die Route und jeden Abschnitt
  assert.match(await page.innerText("#brief header .scale"), /(Kaffeesegeln|Angenehm|Sportlich|Ruppig|No-Go).*(Geringste Tiefe \d|Tiefe unbekannt|Tiefe nachsehen)/s);
  assert.ok((await page.locator(".legs .chip").count()) === (await page.locator(".legs tbody tr").count()) - 1);
  await page.locator(".scale-card summary").click();
  await picture(page, "skala");
  await page.locator(".scale-card summary").click();
  for (const t of ["Wetter unterwegs", "Seewetterbericht", "Wasserstand", "Selbst nachsehen", "Licht", "Häfen am Weg", "Stand der Daten", "Schlag für Schlag"]) assert.ok(await page.locator("#brief h2", { hasText: t }).isVisible(), t);
  assert.match(await page.textContent("#brief h1"), /→ Travemünde/);
  const leg = page.locator(".legs tbody tr").first();
  assert.match(await leg.textContent(), /Bö \d+(\d+° (Stb|Bb)|von (vorn|achtern))/);
  assert.ok((await leg.locator(".hit").count()) >= 2, "Pfeile für Wind und Wellen");
  await page.locator(".legs").scrollIntoViewIfNeeded();
  await picture(page, "schlaege");
  await page.locator(".chart").hover();
  assert.match(await page.textContent(".tip"), /Wind \d{3}° \d+ kn/);
  await page.locator(".todo input").first().check();
  await page.click("#brief >> text=Ändern");
  await page.click("#rail [data-go=brief]");
  assert.ok(await page.locator(".todo input").first().isChecked());
  await picture(page, "ueberblick");
  const download = page.waitForEvent("download");
  await page.click("text=GPX für AvNav");
  assert.match((await download).suggestedFilename(), /^obrigado-\d{8}-\d{4}\.gpx$/);

  await page.click("#rail [data-go=plan]");
  await page.click("#layers >> text=Strom");
  await page.waitForTimeout(400);
  await picture(page, "strom");
  assert.ok(await page.evaluate(() => { const c = document.querySelector("canvas.glyphs"); return c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((v) => v > 0); }));

  say("Strom");
  // Wegpunkt mit der Maus
  await page.click("#add");
  await page.mouse.click(900, 200);
  assert.equal(await page.locator("#points li").count(), 3);
  await page.locator("#points li").nth(1).getByRole("button").click();
  assert.equal(await page.locator("#points li").count(), 2);

  say("Wegpunkt");
  // Sperrfläche
  await page.click("#fences summary");
  await page.click("#zone");
  for (const [x, y] of [[800, 300], [860, 300], [860, 360]]) await page.mouse.click(x, y);
  await page.click("#zone");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage["sailrouting-obrigado"]).zones.length), 1);

  await page.waitForFunction(() => document.querySelector("#result")?.textContent?.includes("Ankunft"), null, { timeout: 60_000 });
  say("Fläche");
  await page.click("#compare-go");
  const began = performance.now();
  await page.waitForFunction(() => document.querySelectorAll("#departures button").length >= 3, null, { timeout: 60_000 });
  // Schon beim Rechnen lässt sich blättern
  await page.waitForFunction(() => { const l = document.getElementById("departures"); l.scrollTop = 40; return l.scrollTop === 40; }, null, { timeout: 60_000 });
  await page.waitForFunction(() => document.getElementById("compare-go").textContent === "Neu vergleichen", null, { timeout: 120_000 });
  assert.equal(await page.evaluate(() => document.getElementById("departures").scrollTop), 40, "Die Liste springt beim Rechnen");
  const times = await page.locator("#departures button").evaluateAll((l) => l.map((b) => Number(b.dataset.time)));
  console.log(`${times.length} Abfahrten in ${((performance.now() - began) / 1000).toFixed(0)} s`);
  assert.ok(times.length > 10 && times.every((t, i) => t % 1800 === 0 && (!i || t - times[i - 1] === 1800)), "Nicht alle 30 min");
  await page.click("#best");
  await page.locator("#departures button.best").click();
  await page.waitForFunction(() => document.querySelector("#result")?.textContent?.includes("Ankunft"), null, { timeout: 60_000 });
  assert.equal(await page.locator("#departures button[aria-pressed=true].best").count(), 1);
  await page.locator("#compare").scrollIntoViewIfNeeded();
  await picture(page, "abfahrten");

  say("Abfahrten");
  // Erfundenes Wetter einschalten, ändern und wieder verlassen
  const settled = (text) => page.waitForFunction((t) => document.querySelector("#gauges")?.textContent.includes(t) && document.querySelector("#result")?.textContent.includes("Ankunft"), text, { timeout: 30_000 });
  await page.click("#invent summary");
  await page.click("text=Erfundenes Wetter einschalten");
  await settled("270° 14 kn");
  assert.ok(await page.locator("#invented").isVisible());
  await page.getByLabel("aus, Grad").fill("90");
  await page.getByLabel("aus, Grad").blur();
  await settled("090° 14 kn");
  await page.getByLabel("Wetterlage").selectOption({ label: "Tief zieht durch" });
  await page.waitForFunction(() => !document.querySelector("#gauges").textContent.includes("090° 14 kn") && document.querySelector("#result").textContent.includes("Ankunft"), null, { timeout: 30_000 });
  await page.locator("#invent").scrollIntoViewIfNeeded();
  await picture(page, "erfunden");
  // Vergangenes Wetter: das Archiv ist hier nachgestellt, Südwind 16 kn
  await page.route(/open-meteo\.com/, (r) => {
    const q = new URL(r.request().url()).searchParams;
    const [from, to] = ["start_date", "end_date"].map((k) => Date.parse(q.get(k)) / 1000);
    const time = Array.from({ length: (to - from) / 3600 + 24 }, (_, i) => from + 3600 * i);
    const flat = (v) => time.map(() => v);
    const values = { wind_speed_10m: 8.25, wind_direction_10m: 180, wind_gusts_10m: 10, wave_height: 0.5, wave_period: 3, wave_direction: 180 };
    const hourly = { time, ...Object.fromEntries(q.get("hourly").split(",").map((k) => [k, flat(values[k])])) };
    return r.fulfill({ json: q.get("latitude").split(",").map(() => ({ hourly })), headers: { "access-control-allow-origin": "*" } });
  });
  await page.getByLabel("Tag", { exact: true }).fill("2024-07-12");
  await page.click("text=Diesen Tag laden");
  await settled("180° 16 kn");
  assert.equal(await page.textContent("#invented"), "Wetter vom 12. Juli 2024");
  assert.match(await page.inputValue("#departure"), /^2024-07-12T/);
  assert.match(await page.textContent("#way"), /ohne Strom/);
  await page.locator("#invent").scrollIntoViewIfNeeded();
  await picture(page, "vergangen");
  // Anderer Tag über die Abfahrt
  await page.fill("#departure", "2024-08-01T09:00");
  await page.locator("#departure").blur();
  await page.waitForFunction(() => document.querySelector("#invented").textContent.includes("1. August 2024") && document.querySelector("#result").textContent.includes("Ankunft"), null, { timeout: 30_000 });
  // Ohne Expertenmodus bleibt nichts an, was man dann nicht mehr abschalten könnte
  await page.locator("#mode label").click();
  await page.waitForFunction(() => !document.querySelector("#status").textContent && document.querySelector("#result").textContent.includes("Ankunft"), null, { timeout: 30_000 });
  assert.equal(await page.locator("#invented").isVisible(), false);
  assert.ok(new Date(await page.inputValue("#departure")) > Date.now() - 3600_000, "Abfahrt bleibt in der Vergangenheit");
  assert.match(await page.textContent("#result .custom"), /einer Sperrfläche/);
  assert.deepEqual(errors, []);
  await context.close();
}

/** Linie auf der Karte finden: Dort wird der Zeiger zur Hand */
async function online(page, from = 0.4) {
  const box = await page.locator("#map").boundingBox();
  const grabs = async (x, y) => {
    await page.mouse.move(x, y);
    return page.evaluate(() => document.querySelector("canvas.maplibregl-canvas").style.cursor === "grab");
  };
  // Vom Rand der Trefferfläche in die Mitte: am Rand eines Punkts träfe der nächste Klick die Linie daneben
  const centre = async (at, value) => {
    const end = async (step) => {
      let v = value;
      while (Math.abs(v + step - value) < 40 && (await at(v + step))) v += step;
      return v;
    };
    return ((await end(-2)) + (await end(2))) / 2;
  };
  for (let x = box.x + box.width * from; x < box.x + box.width * 0.75; x += 13)
    for (let y = box.y + 80; y < box.y + box.height - 20; y += 9) {
      if (!(await grabs(x, y))) continue;
      const middle = await centre((v) => grabs(x, v), y);
      return [x, middle];
    }
  assert.fail("Keine Linie gefunden");
}
const memory = (page) => page.evaluate(() => JSON.parse(localStorage["sailrouting-obrigado"] ?? "{\"course\":null}"));

/** Route anpassen: ziehen, Rückgängig, Orte, zurück zum Wetterweg. Gesucht wird dabei nicht neu */
async function shaped() {
  const { page, errors, context } = await open({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: shots ? 2 : 1 });
  const total = () => page.textContent("#result strong");
  const weather = await total();
  await page.click("#result >> text=Route anpassen");
  await picture(page, "anpassen");
  // Wo der Wetterweg läuft, entscheidet das Wetter. Gezogen wird dorthin, wo neben ihm tiefes Wasser liegt
  const deep = async () => {
    for (const from of [0.35, 0.45, 0.55, 0.65]) {
      const [x, y] = await online(page, from);
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (const pull of [45, -45, 30, -30]) {
        await page.mouse.move(x, y + pull / 3, { steps: 3 });
        await page.mouse.move(x, y + pull, { steps: 8 });
        const clear = page.waitForFunction(() => /Ankunft .* zum Wetterweg/.test(document.querySelector("#shape p").textContent), null, { timeout: 4_000 });
        if (await clear.then(() => true, () => false)) return [x, y, pull];
      }
      await page.keyboard.press("Escape");
      await page.mouse.up();
    }
    assert.fail("Nirgends tiefes Wasser neben dem Wetterweg");
  };
  const [x, y, pull] = await deep();
  assert.equal((await memory(page)).course, null, "Beim Ziehen gilt noch nichts");
  await picture(page, "anpassen-ziehen");
  await page.mouse.up();
  await page.waitForSelector("#course h2");
  await page.waitForFunction((t) => document.querySelector("#result strong")?.textContent !== t, weather);
  const [first, longer] = [await memory(page), await total()];
  assert.equal(first.course.points.filter((p) => p.mine).length, 1);
  assert.match(await page.textContent("#way"), /^Eure Linie, 1 Punkt von euch · Wetter geholt \d\d:\d\d|^Eure Linie, 1 Punkt von euch · Wetter geholt .*\d\d:\d\d/);
  assert.match(await page.textContent("#course .facts"), /^\+.*, \+.* sm zum Wetterweg$/);

  // Escape bricht ein Ziehen ab, danach ist alles wie vorher
  await page.mouse.move(x, y + pull);
  await page.mouse.down();
  await page.mouse.move(x, y + 2 * pull, { steps: 5 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual((await memory(page)).course, first.course);

  // Rückgängig und Wiederholen
  await page.click("#undo");
  await page.waitForFunction((t) => document.querySelector("#result strong")?.textContent === t, weather, { timeout: 60_000 });
  await page.click("#redo");
  await page.waitForFunction((t) => document.querySelector("#result strong")?.textContent === t, longer);

  // Punkt antippen und als Ort merken: Der Name steht dann überall
  await page.mouse.click(x, y + pull);
  await page.click(".menu >> text=Ort merken");
  await page.fill(".menu input", "Tonne <5>");
  await picture(page, "anpassen-punkt");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".place >> text=Tonne <5>");
  assert.match(await page.textContent("#course .knots"), /\d\d:\d\d · Tonne <5>/);
  await page.click("#shaped");
  assert.equal(await page.locator("#shape").isVisible(), false);

  // Andere Abfahrt, dieselbe Linie
  const when = await page.inputValue("#departure");
  await page.fill("#departure", new Date(Date.parse(`${when}Z`) + 3 * 3_600_000).toISOString().slice(0, 16));
  await page.locator("#departure").blur();
  await page.waitForFunction(() => document.querySelector("#course")?.textContent.includes("stammt vom Wetterweg"));
  assert.deepEqual((await memory(page)).course.points, first.course.points);
  await page.click("#rail [data-go=brief]");
  assert.match(await page.textContent("#brief"), /von euch angepasst.*Tonne <5>/s);

  // Speichern, zurück zum Wetterweg, laden
  await page.click("#rail [data-go=plan]");
  await page.fill("#save-name", "Außen herum");
  await page.click("#save");
  await page.locator("#save", { hasText: "Gespeichert" }).waitFor();

  // Neue Vorhersage: Die Linie bleibt Punkt für Punkt, nur Zeiten und Segel ändern sich
  const line = (await memory(page)).course.points;
  await page.click("#way >> text=Wetter auffrischen");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("schon die neueste"));
  await page.route("**/forecast/index.json", async (route) => {
    const index = await (await route.fetch()).json();
    index.made += 60;
    for (const [name, g] of Object.entries(index.grids)) if (name.startsWith("wind")) g.start -= 6 * 3600;
    await route.fulfill({ json: index });
  });
  await page.click("#way >> text=Wetter auffrischen");
  await page.waitForFunction(() => /Neues Wetter: Ankunft (bleibt gleich|.* (früher|später))/.test(document.getElementById("way").textContent), null, { timeout: 60_000 });
  assert.deepEqual((await memory(page)).course.points, line);
  await picture(page, "neues-wetter");
  await page.unroute("**/forecast/index.json");

  // Neuer Weg: erst als Vorschlag daneben, „Unsere behalten“ ändert nichts
  await page.click("#way >> text=Neuen Weg suchen");
  await page.waitForSelector(".offer >> text=Übernehmen", { timeout: 60_000 });
  assert.deepEqual((await memory(page)).course.points, line);
  await picture(page, "neuer-weg");
  await page.click(".offer >> text=Unsere behalten");
  assert.deepEqual((await memory(page)).course.points, line);
  await page.click("#way >> text=Neuen Weg suchen");
  await page.waitForSelector(".offer >> text=Übernehmen", { timeout: 60_000 });
  await page.click(".offer >> text=Durch unsere Punkte");
  await page.waitForFunction(() => document.querySelector(".offer input")?.checked && !document.querySelector(".offer").textContent.includes("Sucht"), null, { timeout: 60_000 });
  await page.click(".offer >> text=Durch unsere Punkte");
  await page.waitForSelector(".offer >> text=Übernehmen", { timeout: 60_000 });
  await page.click(".offer >> text=Übernehmen");
  await page.waitForSelector("#course", { state: "hidden" });
  assert.equal((await memory(page)).course, null);
  await page.waitForFunction(() => document.querySelector("#result strong"), null, { timeout: 60_000 });
  await page.locator("#save", { hasText: "Aktualisieren" }).waitFor();
  // Auch ein Wetterweg, den niemand angefasst hat, verschiebt sich nicht ungesehen. Die Seite sieht selbst nach
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator("#way", { hasText: /Wetterweg, gesucht .*Neues Wetter/s }).waitFor({ timeout: 60_000 });
  assert.ok((await memory(page)).course.held);
  assert.equal(await page.locator("#course").isVisible(), false);
  await page.click("#source >> text=Meine Routen");
  await page.click("#saved >> text=Außen herum");
  await page.click("#saved >> text=Öffnen");
  await page.waitForSelector("#course h2");
  await page.locator("#save", { hasText: "Gespeichert" }).waitFor();
  assert.deepEqual((await memory(page)).course.points, first.course.points);

  // Ort als Ziel, umbenennen, löschen und zurückholen
  await page.locator(".place").click();
  await page.click(".menu >> text=Hierhin");
  await page.waitForFunction(() => document.querySelectorAll("#points select")[1].selectedOptions[0].textContent === "Tonne <5>");
  assert.equal(await page.inputValue("#save-name"), "", "Anderes Ziel, andere Route");
  // Auch ein neues Ziel wirft die eigene Linie nicht weg, der Weg dorthin kommt als Vorschlag
  assert.deepEqual((await memory(page)).course.points.slice(0, -1), first.course.points.slice(0, -1));
  await page.waitForSelector(".offer >> text=Übernehmen", { timeout: 60_000 });
  await page.click(".offer >> text=Übernehmen");
  await page.waitForSelector("#course", { state: "hidden" });
  await page.click("#source >> text=Meine Routen");
  await page.locator("#places-box summary").click();
  await page.locator("#places li button").last().click();
  assert.equal(await page.locator(".place").count(), 0);
  await page.click("#toast >> text=Rückgängig");
  await page.locator("#places li").waitFor();
  await page.click("#source >> text=Wetterweg");
  await page.waitForSelector(".place");

  // Rechtsklick auf die Karte: hier entlang
  await page.waitForFunction(() => document.querySelector("#result strong"), null, { timeout: 60_000 });
  const map = await page.locator("#map").boundingBox();
  await page.mouse.click(map.x + 0.4 * map.width, map.y + 0.7 * map.height, { button: "right" });
  await page.click(".menu >> text=Hier entlang");
  await page.waitForSelector("#course h2");
  assert.ok(await page.locator("#shape").isVisible());
  // Punkt löschen
  await page.locator("#course .knots button").first().click();
  await page.click(".menu >> text=Punkt löschen");
  await page.waitForFunction(() => !document.querySelector("#course .knots li"));
  assert.deepEqual(errors, []);
  await context.close();
}

/** Einfache Route: zeichnen, auch ohne Vorhersage, speichern und nach Monaten wiederfinden */
async function sketched() {
  const now = Math.round(Date.now() / 1000);
  const old = (i, name, points, days) => ({ id: `alt${i}`, name, points, zones: [], saved: now - days * 86_400, distance: 20 + i });
  const list = [
    old(1, "Nach Marstal", [{ lat: 54.425, lon: 10.182 }, { lat: 54.85, lon: 10.54 }], 170),
    old(2, "Fehmarn Süd", [{ lat: 54.385, lon: 11.0 }, { lat: 54.402, lon: 11.2 }], 90),
    old(3, "Schlei", [{ lat: 54.391, lon: 10.194 }, { lat: 54.67, lon: 10.05 }], 60),
    old(4, "Grömitz", [{ lat: 54.085, lon: 10.83 }, { lat: 54.137, lon: 10.97 }], 40),
    old(5, "Gedser", [{ lat: 54.19, lon: 12.085 }, { lat: 54.56, lon: 11.92 }], 20),
    { id: "alt6", name: "Ganz alt", points: [{ lat: 54.462, lon: 9.86 }, { lat: 54.425, lon: 10.182 }], zones: [] },
  ];
  // Am Handy: tippen zeichnet, die Route kommt in die Liste
  const small = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined });
  await small.page.click("#source >> text=Selbst zeichnen");
  const area = await small.page.locator("#map").boundingBox();
  for (const [x, y] of [[0.3, 0.4], [0.7, 0.6]]) await small.page.touchscreen.tap(area.x + x * area.width, area.y + y * area.height);
  assert.equal((await memory(small.page)).course.points.length, 2);
  await picture(small.page, "handy-zeichnen");
  await small.page.click("#shaped");
  await small.page.click("#save");
  await small.page.click("#source >> text=Meine Routen");
  assert.equal(await small.page.locator("#saved .route").count(), 1);
  await small.page.click("#saved .route");
  await picture(small.page, "handy-routen");
  assert.deepEqual(small.errors, []);
  await small.context.close();

  const { page, errors, context } = await open({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: shots ? 2 : 1 });
  await page.evaluate((l) => localStorage.setItem("sailrouting-routes", JSON.stringify(l)), list);
  // Vorhersage fehlt: Zeichnen muss trotzdem gehen
  await page.route("**/forecast/index.json", (r) => r.abort());
  await page.reload();
  await page.locator("#status", { hasText: "fehlgeschlagen" }).waitFor();
  await page.click("#source >> text=Selbst zeichnen");
  assert.match(await page.textContent("#shape p"), /zuerst der Start/);
  await picture(page, "zeichnen-leer");
  const map = await page.locator("#map").boundingBox();
  const at = (x, y) => [map.x + x * map.width, map.y + y * map.height];
  for (const p of [at(0.3, 0.3), at(0.5, 0.45), at(0.7, 0.4)]) await page.mouse.click(...p);
  assert.equal((await memory(page)).course.points.length, 3);
  assert.match(await page.textContent("#shape p"), /^\d+,\d sm .* bei 5,5 kn$/);
  assert.match(await page.textContent("#result"), /Ohne Wetter gerechnet/);
  assert.match(await page.textContent("#course"), /Punkt 1 · \d{3}° · \d+,\d sm/);
  // Mit Vorhersage kommt das Wetter dazu, die Zeichnung ist noch da
  await page.unroute("**/forecast/index.json");
  await page.reload();
  await page.waitForSelector("#result .verdict", { timeout: 60_000 });
  assert.equal((await memory(page)).course.points.length, 3);
  await page.locator("#course .knots button").nth(2).click();
  // So lange hält das Menü einen nachlaufenden Klick aus
  await page.waitForTimeout(500);
  await page.mouse.click(...at(0.1, 0.8));
  assert.equal((await memory(page)).course.points.length, 3, "Der Tipp schließt nur das Menü");
  await page.mouse.click(...at(0.8, 0.6));
  assert.equal((await memory(page)).course.points.length, 4);
  await page.click("#undo");
  assert.equal((await memory(page)).course.points.length, 3);
  await page.click("#shaped");
  assert.match(await page.getAttribute("#save-name", "placeholder"), /^Vor \S.* – vor /, "Ein Vorschlag, den man wiedererkennt");
  await page.fill("#save-name", "Abendrunde");
  await page.click("#save");
  await page.locator("#save", { hasText: "Gespeichert" }).waitFor();
  await picture(page, "zeichnen");
  // Hin und her verliert nichts
  await page.click("#source >> text=Wetterweg");
  await page.waitForFunction(() => document.querySelector("#points select")?.selectedOptions[0].textContent.startsWith("Kiel"));
  await page.click("#source >> text=Selbst zeichnen");
  assert.equal((await memory(page)).course.points.length, 3);
  assert.match(await page.textContent("#save"), /Gespeichert/);

  // Wiederfinden: neueste zuerst, nach Monaten, Suche nach Ort
  await page.click("#source >> text=Meine Routen");
  const names = () => page.locator("#saved .route b").allTextContents();
  assert.deepEqual(await names(), ["Abendrunde", "Gedser", "Grömitz", "Schlei", "Fehmarn Süd", "Nach Marstal", "Ganz alt"]);
  assert.equal(await page.locator("#saved .day").last().textContent(), "Früher");
  await page.waitForTimeout(600);
  await picture(page, "routen");
  await page.fill("#find", "grom");
  assert.deepEqual(await names(), ["Grömitz"]);
  await page.fill("#find", "schilksee marstal");
  assert.deepEqual(await names(), ["Nach Marstal"]);
  // Auf der Karte antippen
  await page.waitForTimeout(700);
  const box = await page.locator("#map").boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.locator("#saved .picked", { hasText: "Nach Marstal" }).waitFor();
  await picture(page, "routen-gewaehlt");
  await page.click("#saved >> text=Rückweg");
  await page.waitForFunction(() => document.querySelector("#points select")?.selectedOptions[0].textContent === "Marstal");
  assert.equal(await page.inputValue("#save-name"), "");
  // Umbenennen, löschen, zurückholen
  await page.click("#source >> text=Meine Routen");
  await page.fill("#find", "");
  await page.click("#saved >> text=Schlei");
  await page.click("#saved >> text=Umbenennen");
  await page.fill("#saved form input", "In die Schlei");
  await page.keyboard.press("Enter");
  await page.click("#saved >> text=Löschen");
  assert.equal((await names()).includes("In die Schlei"), false);
  await page.click("#toast >> text=Rückgängig");
  await page.locator("#saved", { hasText: "In die Schlei" }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
}

async function phone() {
  const { page, errors, context } = await open(devices["Pixel 7"]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Seite ist zu breit");
  await picture(page, "handy");
  // Mit dem Finger: anpassen, Linie ziehen; lange drücken öffnet das Menü
  await page.locator("#result >> text=Route anpassen").tap();
  await page.waitForFunction(() => scrollY === 0);
  const finger = await context.newCDPSession(page);
  const touch = (type, ...touchPoints) => finger.send("Input.dispatchTouchEvent", { type, touchPoints });
  const map = await page.locator("#map").boundingBox();
  const [x, y] = await online(page);
  await touch("touchStart", { x, y });
  for (let i = 1; i <= 6; i++) await touch("touchMove", { x, y: y + 10 * i });
  await touch("touchEnd");
  await page.waitForSelector("#course h2", { state: "attached" });
  assert.equal((await memory(page)).course.points.filter((p) => p.mine).length, 1);
  await picture(page, "handy-anpassen");
  // Ein zweiter Finger heißt zoomen, nicht ziehen
  const before = JSON.stringify((await memory(page)).course);
  await touch("touchStart", { x, y: y + 60 });
  await touch("touchMove", { x, y: y + 80 });
  await touch("touchStart", { x, y: y + 80 }, { x: x + 80, y: y + 80 });
  await touch("touchEnd");
  assert.equal(JSON.stringify((await memory(page)).course), before);
  await page.locator("#shaped").tap();
  await touch("touchStart", { x: map.x + 70, y: map.y + map.height - 50 });
  await page.waitForSelector(".menu");
  await touch("touchEnd");
  await page.waitForTimeout(300);
  assert.ok(await page.locator(".menu >> text=Hierhin").isVisible(), "Das Menü bleibt nach dem Loslassen offen");
  await page.locator(".maplibregl-popup-close-button").tap();
  for (const view of ["brief", "setup", "plan"]) {
    await page.click(`#rail [data-go=${view}]`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${view} ist zu breit`);
  }
  if (shots) {
    await page.locator("#result").scrollIntoViewIfNeeded();
    await page.locator("#compare").scrollIntoViewIfNeeded();
    await picture(page, "handy-plan");
  }
  assert.deepEqual(errors, []);
  await context.close();
}

/** Wasserstand mit erdachten Pegeln und das feine Stromraster der Elbe, das nur bei Bedarf lädt */
async function gauges() {
  const context = await browser.newContext({ locale: "de-DE", timezoneId: "Europe/Berlin", viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/freenauticalchart|openstreetmap/, (r) => r.abort());
  const loaded = [];
  page.on("request", (r) => /current_elbe/.test(r.url()) && loaded.push(r.url()));
  const now = Math.floor(Date.now() / 1000);
  const start = now - 12 * 3600;
  let fine = false;
  await page.route("**/forecast/index.json", async (r) => {
    const index = await (await r.fetch()).json();
    fine = "current_elbe_1" in index.grids;
    index.levels = {
      made: now - 600,
      texts: { Elbe: "Heute <b>höher</b> als sonst." },
      gauges: [
        { id: "cux", name: "Cuxhaven", area: "Elbe", lat: 53.868, lon: 8.717, url: "https://www.bsh.de", start, step: 1800, cm: Array(170).fill(-60), measured: [now - 900, -60] },
        { id: "helgo", name: "Helgoland", area: "Deutsche Bucht", lat: 54.18, lon: 7.89, url: "https://www.bsh.de", tides: [[now + 3600, "HW", 250, 1]] },
      ],
    };
    await r.fulfill({ json: index });
  });
  await page.goto(base);
  await page.waitForSelector("#result strong", { timeout: 60_000 });
  assert.deepEqual(loaded, [], "In der Ostsee braucht niemand die Elbe");
  await page.locator("#points select").nth(0).selectOption({ label: "Helgoland" });
  await page.locator("#points select").nth(1).selectOption({ label: "Cuxhaven" });
  await page.locator("[data-go=brief]").click();
  await page.locator("#levels .low", { hasText: "0,6 m flacher" }).waitFor({ timeout: 60_000 });
  // Bis der neue Weg fertig ist, steht noch der vorige da: Helgoland bis Warnemünde durch den Kanal
  for (let i = 0; fine && i < 200 && !loaded.some((u) => u.includes("current_elbe_1")); i++) await page.waitForTimeout(200);
  if (fine) assert.ok(loaded.some((u) => u.includes("current_elbe_1")), "Das feine Raster fehlt");
  await page.locator("#levels .page", { hasText: "Cuxhaven" }).click();
  assert.match(await page.locator("dialog[open]").innerText(), /0,6 m flacher als in der Seekarte.*Heute <b>höher<\/b> als sonst/s);
  assert.equal(await page.locator("dialog[open] svg path.wind").count(), 1);
  await picture(page, "pegel");
  await page.click("dialog[open] >> text=Schließen");
  await page.click("#levels >> text=Alle Pegel");
  assert.match(await page.locator("dialog[open]").innerText(), /HW \d\d:\d\d: 2,5 m tiefer/);
  await page.fill("dialog[open] input", "cux");
  assert.equal(await page.locator("dialog[open] .page").count(), 1);
  await page.click("dialog[open] >> text=Schließen");

  // Von der Nordsee in die Ostsee geht es durch den Kanal
  await page.locator("[data-go=plan]").click();
  await page.locator("#points select").nth(0).selectOption({ label: "Cuxhaven" });
  await page.locator("#points select").nth(1).selectOption({ label: "Schilksee" });
  await page.locator("#table tr", { hasText: "Schleuse Kiel-Holtenau" }).waitFor({ state: "attached", timeout: 60_000 });
  const steps = (await page.locator("#table tbody tr").allTextContents()).join("|");
  assert.match(steps, /Schleuse Brunsbüttel.*Kanal unter Motor.*Schleuse Kiel-Holtenau.*Weiter auf See/s);
  assert.match(await page.textContent("#result"), /Durch den Nord-Ostsee-Kanal: .*Schleuse Brunsbüttel \d\d:\d\d.*Schleuse Kiel-Holtenau \d\d:\d\d/);
  await picture(page, "kanal");
  await page.locator("[data-go=brief]").click();
  await page.locator("#brief tr", { hasText: "Kanal unter Motor" }).first().waitFor();
  assert.match(await page.textContent("#brief"), /Kanal unter Motor mit 10,2 km\/h, 45 min je Schleuse \(Annahme\)/);
  await picture(page, "kanal-ueberblick");
  assert.deepEqual(errors, []);
  await context.close();
}

/** Der Weg über Claude Code: gebauter Planer im Terminal, sein Link öffnet den Vorschlag */
async function linked() {
  const dist = resolve(import.meta.dirname, "../dist");
  const tool = async (...args) => JSON.parse((await curl(process.execPath, [`${dist}/toern.mjs`, ...args], { env: { ...process.env, TOERN_BASE: process.env.BASE ?? dist } })).stdout);
  const points = [{ name: "Schilksee" }, { name: "Orth" }];
  const departure = new Date(Date.now() + 3_600_000).toISOString();
  const plan = await tool("plan_route", JSON.stringify({ points, departure }), '{"maxWind":1}');
  const got = await tool("propose", JSON.stringify({ title: "Nach Örth <b>", points, departure, why: ["Kurz"], risks: [] }), '{"maxWind":1}');
  assert.equal(got.arrival, plan.arrival);
  assert.equal(got.verdict, "Über euren Grenzen");
  await assert.rejects(tool("current_trip", "{}", '{"wind":1}'), /Diese Grenzen gibt es nicht: wind/);

  const { page, errors, context } = await open({ viewport: { width: 1360, height: 860 } });
  await page.goto(base + new URL(got.link).hash);
  await page.waitForSelector("#offer .verdict", { timeout: 30_000 });
  assert.equal(await page.textContent("#offer h2"), "Nach Örth <b>");
  assert.equal(new URL(page.url()).hash, "");
  await picture(page, "link");
  await page.click("#offer >> text=Übernehmen");
  await page.waitForFunction(() => document.querySelectorAll("#points select")[1].selectedOptions[0].textContent === "Orth");
  await page.goto(`${base}#toern=kaputtkaputt`);
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("keinen lesbaren Vorschlag"));
  assert.deepEqual(errors, []);
  await context.close();
}

try {
  await Promise.all([desktop(), phone(), linked(), shaped(), sketched(), gauges()]);
  console.log("Seite in Ordnung");
} finally {
  await browser.close();
  await server?.close();
}
process.exit();

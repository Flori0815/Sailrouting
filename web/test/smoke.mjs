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
  await picture(page, "einfach");
  await page.locator("#mode label").click();
  await page.click("#table summary");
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
  for (const t of ["Wetter unterwegs", "Seewetterbericht", "Selbst nachsehen", "Licht", "Häfen am Weg", "Stand der Daten", "Schlag für Schlag"]) assert.ok(await page.locator("#brief h2", { hasText: t }).isVisible(), t);
  assert.match(await page.textContent("#brief h1"), /→ Travemünde/);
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
  // Ohne Expertenmodus bleibt nichts an, was man dann nicht mehr abschalten könnte
  await page.locator("#mode label").click();
  await page.waitForFunction(() => !document.querySelector("#status").textContent && document.querySelector("#result").textContent.includes("Ankunft"), null, { timeout: 30_000 });
  assert.equal(await page.locator("#invented").isVisible(), false);
  assert.match(await page.textContent("#result .custom"), /einer Sperrfläche/);
  assert.deepEqual(errors, []);
  await context.close();
}

async function phone() {
  const { page, errors, context } = await open(devices["Pixel 7"]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Seite ist zu breit");
  await picture(page, "handy");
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
  await Promise.all([desktop(), phone(), linked()]);
  console.log("Seite in Ordnung");
} finally {
  await browser.close();
  await server?.close();
}
process.exit();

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
  assert.match(await page.textContent("#status"), /DWD-Lauf .* reicht bis/);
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
  const download = page.waitForEvent("download");
  await page.click("text=GPX für AvNav");
  assert.match((await download).suggestedFilename(), /^obrigado-\d{8}-\d{4}\.gpx$/);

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
  await page.click("#expert summary");
  await page.click("text=Erfundenes Wetter einschalten");
  await settled("270° 14 kn");
  assert.ok(await page.locator("#invented").isVisible());
  await page.getByLabel("aus, Grad").fill("90");
  await page.getByLabel("aus, Grad").blur();
  await settled("090° 14 kn");
  await page.getByLabel("Wetterlage").selectOption({ label: "Tief zieht durch" });
  await page.waitForFunction(() => !document.querySelector("#gauges").textContent.includes("090° 14 kn") && document.querySelector("#result").textContent.includes("Ankunft"), null, { timeout: 30_000 });
  await page.locator("#expert").scrollIntoViewIfNeeded();
  await picture(page, "erfunden");
  await page.click("text=Zurück zur echten Vorhersage");
  await page.waitForFunction(() => /DWD-Lauf/.test(document.querySelector("#status").textContent) && document.querySelector("#result").textContent.includes("Ankunft"), null, { timeout: 30_000 });
  assert.equal(await page.locator("#invented").isVisible(), false);
  assert.deepEqual(errors, []);
  await context.close();
}

async function phone() {
  const { page, errors, context } = await open(devices["Pixel 7"]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Seite ist zu breit");
  await picture(page, "handy");
  if (shots) {
    await page.locator("#result").scrollIntoViewIfNeeded();
    await page.locator("#table").scrollIntoViewIfNeeded();
    await picture(page, "handy-plan");
  }
  assert.deepEqual(errors, []);
  await context.close();
}

try {
  await Promise.all([desktop(), phone()]);
  console.log("Seite in Ordnung");
} finally {
  await browser.close();
  await server?.close();
}
process.exit();

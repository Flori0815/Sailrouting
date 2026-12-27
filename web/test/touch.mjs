/**
 * Bedient alles mit dem Finger, wie am Bildschirm des Pi: echter Server in der Simulation, nur Tippen, keine Tastatur.
 *   BORD=../bord/target/debug/bord node test/touch.mjs [ordner für Bilder]
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const shots = process.argv[2];
const data = mkdtempSync(join(tmpdir(), "finger-"));
writeFileSync(join(data, "config.json"), JSON.stringify({ sources: [{ kind: "demo" }], charts: [], chartDays: 0 }));
const bord = spawn(resolve(process.env.BORD ?? join(root, "../bord/target/debug/bord")), ["serve", "--data", data, "--web", join(root, "dist"), "--port", "8095", "--home", "http://127.0.0.1:9", "--releases", "http://127.0.0.1:9"], { stdio: "ignore" });
const browser = await chromium.launch();
const HOST = "http://127.0.0.1:8095/";
/** Kleiner trifft ein Finger auf See nicht verlässlich */
const LEAST = 44;

async function run() {
  for (let i = 0; i < 100 && !(await fetch(`${HOST}api/system`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, hasTouch: true, locale: "de-DE", timezoneId: "Europe/Berlin" });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/freenauticalchart|openstreetmap/, (r) => r.abort());
  await page.goto(HOST);
  const get = async (path) => (await fetch(`${HOST}api/${path}`)).json();
  const picture = (name) => shots && page.screenshot({ path: `${shots}/finger-${name}.png` });
  const go = async (view) => {
    await page.locator(`#rail [data-go=${view}]`).tap();
    await page.waitForTimeout(300);
  };
  const keys = async (text) => {
    for (const c of text) {
      const upper = c !== c.toLowerCase();
      if (upper !== ((await page.locator("#keys [aria-label=Großbuchstaben][aria-pressed=true]").count()) > 0) && /[a-zäöü]/i.test(c)) await page.locator("#keys [aria-label=Großbuchstaben]").tap();
      await page.locator("#keys button", { hasText: c === " " ? "Leerzeichen" : new RegExp(`^${c.replace(/[.\-]/g, "\\$&")}$`) }).tap();
    }
  };
  /** Jedes sichtbare Bedienelement ist groß genug. Ausgenommen Verweise im Fließtext und die Quelle der Karte */
  const sizes = async (name) => {
    const small = await page.evaluate((least) => {
      const out = [];
      for (const e of document.querySelectorAll("button, a[href], input, select, summary, textarea, .maplibregl-marker:has(.pin)")) {
        const box = e.matches("input[type=checkbox]") ? (e.closest("label") ?? e) : e;
        const r = box.getBoundingClientRect();
        if (!r.width || !e.checkVisibility({ visibilityProperty: true }) || e.closest(".maplibregl-ctrl-attrib, footer, p") || e.matches("[type=file]")) continue;
        if (Math.min(r.width, r.height) < least - 0.5) out.push(`${e.tagName.toLowerCase()} „${(e.ariaLabel || e.textContent || e.id).trim().slice(0, 30)}“ ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
      return out;
    }, LEAST);
    assert.deepEqual(small, [], `${name}: zu klein für den Finger`);
  };

  await page.waitForSelector("#live .gauge");
  await sizes("Fahrt");
  await picture("fahrt");

  // Planen: Ziel aus dem Auswahlblatt, mit Suche auf der Bildschirmtastatur
  await go("plan");
  await page.waitForSelector("#result strong", { timeout: 60_000 });
  await sizes("Planen");
  await picture("planen");
  await page.locator("#points select").nth(1).tap();
  await page.locator("dialog.choose").waitFor();
  await sizes("Hafen wählen");
  await picture("hafen");
  await page.locator("dialog.choose input").tap();
  await keys("burg");
  await picture("suche");
  await page.locator("dialog.choose .choices button", { hasText: "Burgtiefe" }).tap();
  assert.equal(await page.locator("#keys:visible").count(), 0, "Die Tastatur geht mit dem Blatt zu");
  await page.waitForFunction(() => document.querySelectorAll("#points select")[1].selectedOptions[0].textContent === "Burgtiefe");
  // Beim nächsten Mal steht es oben
  await page.locator("#points select").nth(1).tap();
  assert.equal(await page.locator("dialog.choose h3").first().textContent(), "Zuletzt");
  await page.locator("dialog.choose >> text=Schließen").tap();

  // Ablegen: morgen, eine halbe Stunde später
  const before = await page.inputValue("#departure");
  await page.locator("#departure").tap();
  await page.locator("dialog.choose >> text=Morgen").tap();
  await page.locator("dialog.choose >> text=+30 min").tap();
  await sizes("Uhrzeit");
  await picture("uhrzeit");
  await page.locator("dialog.choose >> text=Übernehmen").tap();
  assert.equal((new Date(await page.inputValue("#departure")) - new Date(before)) / 60_000, 24 * 60 + 30);
  await page.locator("#departure").tap();
  await page.locator("dialog.choose >> text=Jetzt").tap();
  await page.locator("dialog.choose >> text=Übernehmen").tap();
  await page.waitForFunction(() => document.querySelector("#result .big"), null, { timeout: 60_000 });

  // Route benennen und speichern, nur mit dem Finger
  await page.locator("#save-name").tap();
  await sizes("Tastatur");
  await keys("Nach Fehmarn");
  await picture("tastatur");
  // Bei offener Tastatur gleich auf den Knopf: Er darf nicht unter dem Finger wegrutschen
  await page.locator("#save").tap();
  await page.locator("#save", { hasText: "Gespeichert" }).waitFor();
  assert.equal((await get("routes"))[0].name, "Nach Fehmarn");

  // Anpassen: Linie ziehen geht im Test der Seite, hier zählt die Größe der Knöpfe
  await page.locator("#result >> text=Route anpassen").tap();
  await sizes("Anpassen");
  await page.locator("#shaped").tap();
  // Lange drücken öffnet das Menü an der Stelle, der Name kommt von der Bildschirmtastatur
  await page.locator("#strip svg").waitFor();
  await page.waitForTimeout(500);
  const map = await page.locator("#map").boundingBox();
  const cdp = await context.newCDPSession(page);
  const spot = [{ x: map.x + 0.5 * map.width, y: map.y + 0.8 * map.height }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: spot });
  await page.locator(".menu").waitFor();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sizes("Menü der Karte");
  await page.locator(".menu >> text=Ort merken").tap();
  await page.locator("#keys").waitFor();
  await page.waitForTimeout(400);
  const [field, top] = [await page.locator(".menu input").boundingBox(), await page.locator("#keys").boundingBox()];
  assert.ok(field.y + field.height <= top.y, "Das Feld liegt unter der Tastatur");
  await keys("Bucht 7");
  await picture("ort");
  await page.locator("#keys >> text=Fertig").tap();
  await page.locator(".place", { hasText: "Bucht 7" }).waitFor();
  await page.locator("#source >> text=Meine Routen").tap();
  await page.locator("#saved .route").tap();
  await sizes("Meine Routen");
  await page.locator("#source >> text=Wetterweg").tap();

  await go("brief");
  await sizes("Überblick");
  if (await page.locator("#levels button").count()) {
    await page.locator("#levels button").last().tap();
    await sizes("Pegel");
    await page.locator("dialog[open] >> text=Schließen").tap();
  }
  await page.locator("#pages summary").tap();
  await sizes("Wetterseiten");

  await go("log");
  await sizes("Logbuch");
  await page.locator("#log-text").tap();
  await keys("Delfin");
  await page.locator("#keys >> text=Fertig").tap();
  await page.locator("#log-days li", { hasText: "Delfin" }).waitFor();
  await page.locator("#log-days li button").first().tap();
  await sizes("Eintrag ändern");
  await page.locator("#log-days textarea").tap();
  await page.locator("#keys [aria-label='Neue Zeile']").tap();
  await page.locator("#log-days >> text=Abbrechen").tap();

  // Experte: alles aufklappen, eine Grenze mit + und eine Zahl über die Tasten ändern
  await go("setup");
  await page.locator("#setup .expert-switch").tap();
  await page.locator("#setup summary", { hasText: "Alarme" }).waitFor();
  await page.evaluate(() => document.querySelectorAll("#setup details").forEach((d) => (d.open = true)));
  await sizes("Boot, Experte");
  await page.getByLabel(/Tiefe unter/).tap();
  await page.locator("#keys >> text=Leeren").tap();
  await keys("3,5");
  await picture("zahl");
  await page.locator("#keys >> text=Fertig").tap();
  for (let i = 0; i < 50 && (await get("config")).limits.depth !== 3.5; i++) await page.waitForTimeout(100);
  assert.equal((await get("config")).limits.depth, 3.5);
  await go("plan");
  await page.evaluate(() => document.querySelectorAll("#panel [data-view=plan] details").forEach((d) => (d.open = true)));
  await sizes("Planen, Experte");
  const depth = page.locator("#form .stepper").first();
  const old = Number(await depth.locator("input").inputValue());
  await depth.locator("button").last().tap();
  assert.equal(Number(await depth.locator("input").inputValue()), old + 0.5);
  // Gedrückt halten zählt weiter
  const more = await depth.locator("button").last().boundingBox();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: more.x + 20, y: more.y + 20 }] });
  await page.waitForTimeout(1000);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.ok(Number(await depth.locator("input").inputValue()) >= old + 1.5);
  const set = await depth.locator("input").inputValue();
  assert.ok(await page.evaluate((v) => Object.values(localStorage).some((t) => t.includes(`"depth":${v}`)), Number(set)), "Die Grenze gilt");

  // Vergangenes Wetter: Tag aus vielen Jahren, ohne das Fenster des Browsers
  await go("plan");
  await page.evaluate(() => (document.querySelector("#invent").open = true));
  const day = page.locator("#play input[type=date]");
  const last = await day.inputValue();
  await day.tap();
  await page.locator("dialog.choose >> text=− Jahr").tap();
  await page.locator("dialog.choose >> text=+ Jahr").tap();
  await page.locator("dialog.choose >> text=+ Tag").tap();
  await page.locator("dialog.choose >> text=− Jahr").tap();
  await sizes("Tag wählen");
  await picture("tag");
  await page.locator("dialog.choose >> text=Übernehmen").tap();
  assert.equal(await day.inputValue(), `${last.slice(0, 4) - 1}${last.slice(4)}`);

  // Nichts führt aus der Seite hinaus
  const pages = context.pages().length;
  await page.locator(".maplibregl-ctrl-attrib a").first().tap();
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("Am Handy öffnen"));
  await page.locator("footer a", { hasText: "Lizenzen" }).tap();
  await page.locator("dialog.choose iframe").waitFor();
  await page.locator("dialog.choose >> text=Schließen").tap();
  assert.deepEqual([context.pages().length, page.url()], [pages, HOST]);
  assert.deepEqual(errors, []);
}

let failed = false;
try {
  await run();
  console.log("Alles mit dem Finger bedienbar");
} catch (e) {
  failed = true;
  console.error(e);
  if (shots) for (const p of browser.contexts()[0]?.pages() ?? []) await p.screenshot({ path: `${shots}/finger-fehler.png` });
} finally {
  bord.kill();
  await browser.close();
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

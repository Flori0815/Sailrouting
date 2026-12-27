/**
 * Bedient die Seite wie an Bord: echter Server in der Simulation, dazu die Homepage mit einem nachgestellten GitHub.
 *   BORD=../bord/target/debug/bord node test/board.mjs [ordner für Bilder]
 * Mit SAILSIM=<web/dist> und ORC=<Ordner der Tabellen> läuft auch der echte SailSim, sonst ein Platzhalter.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");
const root = resolve(import.meta.dirname, "..");
const shots = process.argv[2];
const data = mkdtempSync(join(tmpdir(), "bord-"));
// Keine Karten und keine Homepage: Der Test läuft ohne Netz, wie auf See
writeFileSync(join(data, "config.json"), JSON.stringify({ sources: [{ kind: "demo" }], charts: [], chartDays: 0 }));
// Wie im Paket für den Pi: die Seite und daneben der SailSim
const opt = join(data, "opt");
const web = join(opt, "versions/2026.01.02-0800/web");
const { SAILSIM, ORC } = process.env;
mkdirSync(join(web, "sailsim"), { recursive: true });
for (const name of readdirSync(join(root, "dist"))) if (!["sailsim", "wetterseiten.json"].includes(name)) symlinkSync(join(root, "dist", name), join(web, name));
if (SAILSIM) {
  cpSync(SAILSIM, join(web, "sailsim"), { recursive: true });
  cpSync(ORC, join(data, "orc"), { recursive: true });
} else writeFileSync(join(web, "sailsim/index.html"), "<!doctype html><h1>Platzhalter</h1>");
writeFileSync(join(web, "../VERSION"), "2026.01.02-0800");
writeFileSync(join(web, "changelog.json"), JSON.stringify([{ version: "2026.01.02-0800", changes: ["Erste Fassung"] }]));
// Wetterseiten: eine hohe Seite mit schwebendem Hinweis, eine kaputte und eine, die der Pi nicht abrufen darf
let calls = 0;
const site = createServer((q, r) => {
  if (q.url === "/weg") return r.writeHead(404).end("weg");
  calls++;
  r.setHeader("content-type", "text/html; charset=utf-8");
  r.end(`<!doctype html><body style="margin:0;font:32px sans-serif"><div style="position:fixed;inset:0;background:red">Cookies?</div><h1>Seewetter ${calls}</h1><div style="height:3000px;background:linear-gradient(#cde,#246)"></div><p>Ende</p>`);
}).listen(8099, "127.0.0.1");
writeFileSync(join(web, "wetterseiten.json"), JSON.stringify([
  { id: "see", name: "Seewetter", by: "Amt", url: "http://127.0.0.1:8099/" },
  { id: "weg", name: "Kaputt", by: "Amt", url: "http://127.0.0.1:8099/weg" },
  { id: "windy", name: "Windy", by: "windy.com", url: "https://www.windy.com/", live: true, embed: "http://127.0.0.1:8099/live" },
]));
// Als root startet Chromium nur ohne Sandkasten; auf dem Pi läuft der Server ohne Rechte und mit
const wrapper = join(data, "browser.sh");
writeFileSync(wrapper, `#!/bin/sh\nexec "${chromium.executablePath()}" --no-sandbox "$@"\n`, { mode: 0o755 });
// GitHub mit einer neueren Fassung
const github = createServer((q, r) => r.end(JSON.stringify(q.url.endsWith("version.json") ? { version: "2026.01.03-0800" } : [{ version: "2026.01.03-0800", changes: ["Etwas Neues"] }]))).listen(8098, "127.0.0.1");
const report = (text, running) => writeFileSync(join(opt, "update.json"), JSON.stringify({ time: Date.now() / 1000, text, running, failed: false }));
report("Eingerichtet", false);
const bord = spawn(resolve(process.env.BORD ?? join(root, "../bord/target/debug/bord")), ["serve", "--data", data, "--web", web, "--port", "8097", "--home", "http://127.0.0.1:9", "--releases", "http://127.0.0.1:8098"], { stdio: "ignore", env: { ...process.env, BORD_BROWSER: wrapper } });
const home = await preview({ root, preview: { port: 4312, host: "127.0.0.1" }, logLevel: "error" });
const browser = await chromium.launch();

async function open(url, setup = async () => {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: "de-DE", timezoneId: "Europe/Berlin" });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/freenauticalchart|openstreetmap|SailSim|githubusercontent/, (r) => r.abort());
  await setup(page);
  await page.goto(url);
  return { page, errors };
}
const until = (page, id, text) => page.waitForFunction(([i, t]) => document.getElementById(i)?.textContent?.includes(t), [id, text], { timeout: 60_000 });
const view = (page, name) => page.click(`#rail [data-go=${name}]`);
const picture = (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
const get = async (path) => (await fetch(`http://127.0.0.1:8097/api/${path}`)).json();

async function onBoard() {
  for (let i = 0; i < 100 && !(await get("system").catch(() => null)); i++) await new Promise((r) => setTimeout(r, 100));
  const { page, errors } = await open("http://127.0.0.1:8097/");
  await until(page, "live", "Segel:");
  assert.doesNotMatch(await page.textContent("#live"), /Polare|Mehr Werte/);
  assert.match(await page.textContent("#live"), /Fahrt ü. Grund\d+,\d/);

  // Ein Tipp auf den Wert zeigt seine Quelle
  assert.match(await page.textContent("#origins"), /GPS\s*Simulation/);
  // Der Finger liegt länger als eine Sekunde, solange kommen neue Werte: Der Klick muss trotzdem ankommen
  await page.locator("#live .gauge", { hasText: "Wassertiefe" }).click({ delay: 1500 });
  assert.match(await page.locator("#sheet details[open]").textContent(), /Tiefe.*Simulation, nicht euer Boot/);
  await page.click("#sheet >> text=Schließen");

  // Törn planen und an den Plotter geben
  await view(page, "plan");
  await page.locator("#points select").first().selectOption({ label: "Eigene Position" });
  await until(page, "result", "Ankunft");
  // Abschnitt im SailSim: ohne Adresszeile braucht es einen Weg zurück
  await view(page, "brief");
  await page.locator("#brief a.sim").first().click();
  assert.match(await page.getAttribute("#sim iframe", "src"), /^sailsim\/\?boot=obrigado#titel=.*&i=0&route=\d+,\d+,\w+,/);
  const inside = page.frameLocator("#sim iframe");
  if (SAILSIM) {
    await inside.getByText(/Abschnitt 1 von/).waitFor();
    await inside.locator("#g-speed", { hasText: /[1-9]/ }).waitFor({ timeout: 40_000 });
    await picture(page, "sailsim");
  } else await inside.getByText("Platzhalter").waitFor();
  await page.click("#sim >> text=Schließen");
  await page.locator("#sim").waitFor({ state: "detached" });
  await view(page, "plan");
  await page.click("#result >> text=Diese Route fahren");
  await until(page, "live", "Am Ziel");
  const route = (await get("state")).route;
  assert.ok(route.points.length >= 2);
  // Der Plan vom Ablegen liegt auf dem Pi, jeder Punkt mit Zeit
  assert.equal(route.stops.length, route.points.length);
  assert.ok(route.stops.every((s) => s.due > 1e9));
  await page.locator("button.lead", { hasText: /Im Plan|(hinter|vor) Plan/ }).waitFor({ timeout: 20_000 });
  await picture(page, "route");
  await page.click("button.lead");
  await page.locator(".voyage tr.now").waitFor();
  assert.equal(await page.locator(".voyage tbody tr").count(), route.points.length);
  assert.match(await page.locator(".voyage tbody tr").last().textContent(), /\d\d:\d\d\d\d:\d\d/);
  await picture(page, "plan-und-stand");
  await page.click(".voyage >> text=Ab hier neu vergleichen");
  await until(page, "toast", "Verglichen wird ab jetzt");
  const reset = (await get("state")).route;
  assert.notEqual(reset.stops.at(-1).due, route.stops.at(-1).due);
  await page.locator(".voyage .lead", { hasText: "Im Plan" }).waitFor();
  await page.click(".voyage >> text=Schließen");

  // Unterwegs ausweichen: Rest der Route ab der eigenen Position ändern, dann weiterfahren
  await page.click("text=Route ändern");
  await page.locator("#shape").waitFor();
  assert.match(await page.textContent("#way"), /Eure Linie · Wetter geholt/);
  const chart = await page.locator("#map").boundingBox();
  await page.mouse.click(chart.x + 0.3 * chart.width, chart.y + 0.8 * chart.height, { button: "right" });
  await page.click(".menu >> text=Hier entlang");
  await page.locator("#course .knots li").waitFor();
  await picture(page, "ausweichen");
  await page.click("#shaped");
  await page.click("#result >> text=Diese Route fahren");
  await until(page, "live", "Am Ziel");
  const changed = (await get("state")).route;
  assert.deepEqual([changed.name, changed.leg, changed.points.length], [route.name, 1, route.points.length - route.leg + 2]);
  // Der alte Plan bleibt der Vergleich; nur am neuen Punkt gibt es keine geplante Zeit
  assert.equal(changed.stops.at(-1).due, reset.stops.at(-1).due);
  assert.equal(changed.stops.filter((s) => s.due === null).length, 1);
  // Im Nord-Ostsee-Kanal: Kilometer, Liegeplatz, Funk und Tagfahrzeit statt Wind
  const put = (r) => page.evaluate((r) => fetch("/api/route", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(r) }).then((a) => a.ok), r);
  assert.ok(await put({ name: "Kanal", points: [{ lat: 54.3143, lon: 9.7129 }, { lat: 54.3416, lon: 9.7499 }, { lat: 54.3655, lon: 10.1421 }] }));
  await until(page, "live", "Nord-Ostsee-Kanal, Richtung Kiel");
  assert.match(await page.textContent("#live"), /km 6\d,\dUKW 3.*Nächster Halt Borgstedter See.*Tagfahrzeit|ab \d\d:\d\d/s);
  assert.equal(await page.locator("#live .rose").count(), 0);
  await picture(page, "im-kanal");
  assert.ok(await put(changed));
  await until(page, "live", "Zum Wegpunkt");
  // Ein eigener Ort liegt auf dem Pi
  await view(page, "plan");
  await page.mouse.click(chart.x + 0.6 * chart.width, chart.y + 0.8 * chart.height, { button: "right" });
  await page.click(".menu >> text=Ort merken");
  await page.fill(".menu input", "Ankerbucht");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".place >> text=Ankerbucht");
  assert.deepEqual((await get("places")).map((p) => p.name), ["Ankerbucht"]);
  await view(page, "drive");

  // Mensch über Bord: erst der zweite Tipp zählt
  await page.click("#mob");
  assert.equal((await get("state")).mob, null);
  await page.click("#mob");
  await page.waitForSelector("#alarms li");
  assert.ok((await get("state")).mob);
  await picture(page, "mob");
  await page.locator("#alarms button").first().click();
  await page.waitForFunction(() => ![...document.querySelectorAll("#alarms li")].some((l) => /über Bord/i.test(l.textContent) && !l.classList.contains("quiet")));
  for (let i = 0; i < 2; i++) {
    await page.click("text=MOB beenden");
    await page.waitForTimeout(600);
  }
  assert.equal((await get("state")).mob, null);
  await page.click("text=Route beenden");
  await page.waitForFunction(() => !document.getElementById("live").textContent.includes("Am Ziel"));

  // Logbuch
  await view(page, "log");
  await page.fill("#log-text", "Delfin <b>an</b> Backbord");
  await page.click("#log-add");
  await until(page, "log-days", "Delfin <b>an</b> Backbord");
  const templates = await get("templates");
  const asked = templates.groups.flatMap((g) => g.items).find((t) => t.ask?.[0]?.choices);
  await page.locator("#log-pick").getByRole("button", { name: asked.label, exact: true }).click();
  for (const q of asked.ask) {
    if (q.choices) await page.locator("#log-ask .choices button").first().click();
    else {
      await page.locator("#log-ask input").fill("1013");
      await page.click("#log-ask >> text=Weiter");
    }
  }
  await page.waitForFunction((n) => document.querySelectorAll("#log-days li").length > n, 1);
  const row = page.locator("#log-days li", { hasText: "Delfin" });
  await row.getByRole("button").click();
  await page.locator("#log-days textarea").fill("Zwei Delfine");
  await page.click("#log-days >> text=Speichern");
  await until(page, "log-days", "Zwei Delfine");
  await picture(page, "logbuch");

  // Einrichten
  await view(page, "setup");
  assert.equal(await page.locator("#setup input:not([role=switch])").count(), 0);
  await page.locator("#setup .expert-switch").click();
  await page.locator("#setup summary", { hasText: "Alarme" }).click();
  await page.getByLabel(/Tiefe unter/).fill("20");
  await page.getByLabel(/Tiefe unter/).blur();
  await page.waitForFunction(() => /tief/i.test(document.getElementById("alarms").textContent), null, { timeout: 10_000 });
  assert.equal((await get("config")).limits.depth, 20);
  await picture(page, "mehr");

  // QR-Codes für die Crew: der Router im Netz und der Plotter im WLAN
  await page.click("#share");
  await page.waitForFunction(() => [...document.querySelectorAll("#sheet .qr")].filter((i) => i.naturalWidth > 100).length === 2);
  const links = await page.locator("#sheet .codes a").evaluateAll((l) => l.map((a) => a.href));
  assert.equal(links[0], "https://flori0815.github.io/Sailrouting/");
  assert.match(links[1], /^http:\/\/[\d.]+:8097\/$/);
  await picture(page, "crew");
  await page.click("#sheet >> text=Schließen");

  // Der Schlüssel für GitHub kommt über einen QR-Code aufs Handy
  await page.locator("#setup summary", { hasText: "Logbuch und Abgleich" }).click();
  await page.getByLabel("Repo für das Logbuch").fill("git@github.com:boot/log.git");
  await page.locator("#setup details", { hasText: "Schlüssel aufs Handy" }).getByRole("button", { name: "Speichern" }).click();
  await until(page, "toast", "Gespeichert");
  await page.waitForTimeout(500);
  await page.click("text=Schlüssel aufs Handy");
  await page.waitForFunction(() => document.querySelector("#key img")?.naturalWidth > 100);
  await page.locator("#key").scrollIntoViewIfNeeded();
  await picture(page, "schluessel-pi");
  const address = await page.getAttribute("#key a", "href");
  assert.match(address, /^http:\/\/[\d.]+:8097\/schluessel$/);
  const phone = await browser.newPage({ viewport: { width: 390, height: 780 } });
  await phone.goto(address.replace(/\/\/[\d.]+/, "//127.0.0.1"));
  assert.equal(await phone.getAttribute("a.go", "href"), "https://github.com/boot/log/settings/keys/new");
  await phone.click("#copy");
  assert.equal(await phone.textContent("#copy"), "Kopiert");
  assert.equal(await phone.evaluate(() => getSelection().toString()), await (await fetch("http://127.0.0.1:8097/api/key")).text());
  await picture(phone, "schluessel-handy");
  await phone.close();
  await page.locator("#setup summary", { hasText: "Logbuch und Abgleich" }).click();

  // Simulation beenden: Alles Erfundene ist weg, dann neu starten und eine Kollision auslösen
  await page.click("#simulation >> text=Beenden");
  await page.locator("#simulation").waitFor({ state: "hidden" });
  await page.locator("#setup button", { hasText: "Simulation starten" }).waitFor({ state: "attached" });
  const calm = await get("state");
  assert.deepEqual([calm.simulation, calm.values.pos, calm.ships.length, (await get("log")).length], [null, null, 0, 0]);
  // Gefahrene Routen kommen von selbst zu „Meine Routen“, die der Übung nicht
  assert.deepEqual(await get("routes"), []);
  await view(page, "plan");
  await page.click("#source >> text=Selbst zeichnen");
  const sea = await page.locator("#map").boundingBox();
  for (const x of [0.4, 0.6]) await page.mouse.click(sea.x + x * sea.width, sea.y + 0.5 * sea.height);
  await page.click("#shaped");
  for (const trips of [1, 2]) {
    await page.click("#result >> text=Diese Route fahren");
    await page.waitForFunction(async (n) => (await (await fetch("/api/routes")).json())[0]?.trips === n, trips);
    await view(page, "plan");
  }
  const [sailed, ...others] = await get("routes");
  assert.deepEqual([others.length, sailed.course.drawn, sailed.used > 1e9, (await get("state")).route.points.length], [0, true, true, 2]);
  await page.click("#source >> text=Meine Routen");
  await page.locator("#saved .route", { hasText: "2-mal gefahren" }).waitFor();
  await picture(page, "meine-routen");
  await view(page, "drive");
  await view(page, "setup");
  await page.locator("#setup summary", { hasText: "Verteilen und aufzeichnen" }).click();
  await until(page, "setup", "Port 10110");
  await page.locator("#setup summary", { hasText: "Simulation" }).click();
  await page.locator("#setup").getByLabel(/Wind, kn/).fill("24");
  await picture(page, "simulation");
  await page.click("#setup >> text=Simulation starten");
  await until(page, "simulation", "nicht euer Boot");
  await until(page, "live", "Segel:");
  assert.equal((await get("state")).simulation.wind, 24);
  await page.click("#simulation >> text=Kollision");
  await until(page, "alarms", "GEGNER UEBUNG");
  await picture(page, "kollision");
  await view(page, "setup");

  // Update auf Knopfdruck; den Updatedienst spielt der Test
  await page.locator("#setup summary", { hasText: "Programm und Updates" }).click();
  await until(page, "program", "Erste Fassung");
  assert.equal(await page.locator("#program >> text=Herunterladen").count(), 0);
  await page.click("#program >> text=Nach Updates suchen");
  await until(page, "program", "Etwas Neues");
  await page.locator("#program").scrollIntoViewIfNeeded();
  await picture(page, "update");
  await page.click("#program >> text=Herunterladen und einspielen");
  await until(page, "program", "Updatedienst startet");
  assert.ok(existsSync(join(data, "update-wunsch")));
  report("Lädt 2026.01.03-0800", true);
  await until(page, "program", "Lädt 2026.01.03-0800 …");
  assert.ok(await page.locator("#program button.main").isDisabled());
  report("2026.01.03-0800 liegt bereit, wird aber erst im Hafen eingespielt", false);
  await until(page, "program", "erst im Hafen");

  // Fällt der Server aus, darf keine alte Lage stehen bleiben
  await view(page, "drive");
  await pages;
  bord.kill();
  await until(page, "alarms", "Keine Verbindung");
  assert.doesNotMatch(await page.textContent("#live"), /Fahrt ü. Grund\d/);
  assert.deepEqual(errors, []);
}

/** Wetterseiten: einmal geöffnet, danach ohne Internet da */
async function weather() {
  for (let i = 0; i < 100 && !(await get("system").catch(() => null)); i++) await new Promise((r) => setTimeout(r, 100));
  const { page, errors } = await open("http://127.0.0.1:8097/");
  await view(page, "brief");
  await page.locator("#pages .page", { hasText: "Seewetter" }).click();
  await page.locator("#page img").waitFor({ timeout: 60_000 });
  const size = () => page.locator("#page img").evaluate(async (i) => (await i.decode(), [i.naturalWidth, i.naturalHeight]));
  const [w, h] = await size();
  assert.ok(w === 1230 && h > 4500 && h < 5500, `Ganze Seite: ${w} × ${h}`);
  // Der schwebende Hinweis ist weg: oben ist nichts rot
  const red = await page.locator("#page img").evaluate((i) => {
    const c = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
    c.drawImage(i, 1200, 5, 1, 1, 0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data];
  });
  assert.ok(red[1] > 200, String(red));
  assert.equal(await page.locator("#page a").count(), 0, "Am Pi führt nichts aus der Seite hinaus");
  await picture(page, "wetterseite");
  // Ohne Internet: Das alte Bild bleibt, der Grund steht dabei
  site.close();
  site.closeAllConnections();
  await page.click("#page >> text=Neu holen");
  await until(page, "page", "Nicht erneuert: Kein Internet");
  assert.deepEqual(await size(), [w, h]);
  await page.click("#page >> text=Schließen");
  site.listen(8099, "127.0.0.1");
  await page.click("#pages >> text=Alle für unterwegs holen");
  await until(page, "toast", "1 von 2 geholt");
  await page.locator("#pages .page", { hasText: "Fehler (404)" }).waitFor();
  assert.equal((await fetch("http://127.0.0.1:8097/api/weather/windy", { method: "POST" })).status, 502);
  await page.locator("#pages").scrollIntoViewIfNeeded();
  await picture(page, "wetterseiten");

  // Am Handy: Bildschirmfoto ablegen, dann steht es auch am Pi
  const phone = await browser.newPage({ viewport: { width: 390, height: 780 }, locale: "de-DE" });
  await phone.goto("http://localhost:8097/");
  await view(phone, "brief");
  await phone.locator("#pages .page", { hasText: "Windy" }).click();
  await phone.locator("#page iframe").waitFor();
  assert.equal(await phone.getAttribute("#page a", "href"), "https://www.windy.com/");
  await phone.setInputFiles("#page input[type=file]", { name: "x.png", mimeType: "image/png", buffer: await phone.screenshot() });
  await phone.locator("#page img").waitFor();
  await picture(phone, "wetterseite-handy");
  await phone.close();
  assert.ok((await get("weather")).find((p) => p.id === "windy").time);
  // Eigene Seiten nur öffentlich
  await page.click("#pages summary");
  await page.fill("#pages [aria-label='Name der Seite']", "Router");
  await page.fill("#pages [type=url]", "https://192.168.1.1/");
  await page.locator("#pages form button").click();
  await until(page, "toast", "öffentlichen Seite");
  await page.fill("#pages [type=url]", "https://hafen.example/wetter");
  await page.locator("#pages form button").click();
  await page.locator("#pages .page", { hasText: "Router" }).waitFor();
  await page.click("[aria-label='Router löschen']");
  await page.locator("#pages .page", { hasText: "Router" }).waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  await page.close();
}

/** Homepage mit Zugang zum privaten Repo */
async function synced() {
  const files = new Map([
    ["templates.json", { groups: [{ name: "Fahrt", items: [{ id: "los", label: "Leinen los", type: "fahrt", text: "Leinen los." }] }] }],
    ["entries/2026-07-01/080000_ab12cd34.json", { id: "ab12cd34", ts: "2026-07-01T08:00:00Z", type: "ereignis", text: "Eintrag vom Boot" }],
    ["routes/11223344.json", { id: "11223344", name: "Vom Boot", points: [{ lat: 54.42, lon: 10.2 }, { lat: 54.6, lon: 10.4 }], zones: [] }],
    ["places/55667788.json", { id: "55667788", name: "Ankerplatz", lat: 54.5, lon: 10.3 }],
  ]);
  const text = (v) => Buffer.from(JSON.stringify(v)).toString("base64");
  const sha = (path) => Buffer.from(path + JSON.stringify(files.get(path))).toString("hex");
  const { page, errors } = await open(home.resolvedUrls.local[0], async (p) => {
    await p.route("https://api.github.com/**", (route) => {
      const request = route.request();
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
      const send = (status, body) => route.fulfill({ status, headers, contentType: "application/json", body: JSON.stringify(body) });
      if (request.method() === "OPTIONS") return send(200, {});
      if (request.headers().authorization !== "Bearer geheim") return send(401, { message: "Bad credentials" });
      const path = new URL(request.url()).pathname.replace("/repos/boot/log/", "");
      if (path.startsWith("git/trees")) return send(200, { tree: [...files.keys()].map((f) => ({ path: f, sha: sha(f), type: "blob" })) });
      if (path.startsWith("git/blobs")) return send(200, { content: text(files.get([...files.keys()].find((f) => path.endsWith(sha(f))))) });
      const file = path.replace("contents/", "");
      const body = request.postDataJSON();
      if (files.has(file) && body.sha !== sha(file)) return send(409, { message: "sha passt nicht" });
      if (request.method() === "DELETE") files.delete(file);
      else files.set(file, JSON.parse(Buffer.from(body.content, "base64").toString()));
      return send(200, {});
    });
  });
  await page.click("#share");
  await page.waitForFunction(() => document.querySelector("#sheet .qr")?.naturalWidth > 100);
  assert.deepEqual(await page.locator("#sheet .codes a").evaluateAll((l) => l.map((a) => a.href)), [page.url().split("#")[0]]);
  await picture(page, "crew-homepage");
  await page.click("#sheet >> text=Schließen");
  await page.setViewportSize({ width: 390, height: 780 });
  assert.ok((await page.locator("#top").boundingBox()).height < 60, "Leiste bleibt einzeilig");
  await picture(page, "leiste-handy");
  await page.setViewportSize({ width: 1280, height: 720 });
  await view(page, "setup");
  await page.locator("#setup .expert-switch").click();
  await page.getByLabel("Privates Repo").fill("boot/log");
  await page.getByLabel("Zugangsschlüssel").fill("falsch");
  await page.locator("#setup").getByRole("button", { name: "Verbinden" }).last().click();
  await until(page, "toast", "Bad credentials");
  await page.getByLabel("Zugangsschlüssel").fill("geheim");
  await page.locator("#setup").getByRole("button", { name: "Verbinden" }).last().click();
  await until(page, "setup", "Verbunden mit boot/log");

  await view(page, "log");
  await until(page, "log-days", "Eintrag vom Boot");
  await page.click("text=Leinen los");
  await until(page, "log-days", "Leinen los.");
  await page.locator("#log-days li", { hasText: "vom Boot" }).getByRole("button").click();
  await page.locator("#log-days textarea").fill("Berichtigt: ä ö ü ß");
  await page.click("#log-days >> text=Speichern");
  await until(page, "log-days", "ä ö ü ß");
  assert.equal(files.get("entries/2026-07-01/080000_ab12cd34.json").text, "Berichtigt: ä ö ü ß");
  const added = [...files].find(([, v]) => v.template_id === "los");
  assert.match(added[0], /^entries\/\d{4}-\d\d-\d\d\/\d{6}_[0-9a-f]{8}\.json$/);

  await view(page, "plan");
  // Eigene Orte kommen aus demselben Repo
  await page.locator(".place", { hasText: "Ankerplatz" }).waitFor();
  assert.ok(await page.locator("#points option", { hasText: "Ankerplatz" }).count());
  await page.click("#source >> text=Meine Routen");
  await page.click("#saved >> text=Vom Boot");
  await page.click("#saved >> text=Öffnen");
  assert.equal(await page.locator("#points li").count(), 2);
  await page.fill("#save-name", "Von zu Hause");
  await page.click("#save-new");
  await until(page, "save", "Gespeichert");
  assert.ok([...files.values()].some((v) => v.name === "Von zu Hause"));
  assert.deepEqual(errors, []);
}

let failed = false;
let pages;
try {
  pages = weather();
  await Promise.all([onBoard(), synced(), pages]);
  console.log("Bordbetrieb und Abgleich in Ordnung");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  bord.kill();
  await browser.close();
  await home.close();
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

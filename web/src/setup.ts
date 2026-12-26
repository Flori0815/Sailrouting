/** Einrichten: an Bord Quellen, Alarme, Karten und Abgleich; auf der Homepage der Zugang zum Logbuch */
import { $, attempt, button, field, make, toast } from "./dom.ts";
import { expert, expertSwitch } from "./expert.ts";
import { row } from "./freshness.ts";
import type { Origin, System } from "./origins.ts";
import { number, onDay } from "./plan.ts";
import { programPart } from "./program.ts";
import { access, api, GithubStore, setAccess } from "./sync.ts";

type Source = { kind: "tcp"; address: string } | { kind: "udp"; port: number } | { kind: "demo" };
interface Config {
  sources: Source[];
  limits: { depth: number; cpa: number; tcpa: number; arrival: number };
  logbook: string;
  charts: string[];
  chartDays: number;
  autoLog: boolean;
}
/** Was „Boot“ von den anderen Teilen der Seite zeigt */
interface Extras {
  origins: () => Origin[];
}
const part = (title: string, ...children: (Node | string)[]) => make("details", {}, make("summary", { textContent: title }), ...children);
const stand = (list: Origin[]) =>
  ["Wetter", "Karte", "Boot", "Abgleich"].flatMap((g) => {
    const own = list.filter((o) => o.group === g);
    return [make("h3", { textContent: g }), ...own.map(row)];
  });

const NAMES: Record<string, string> = { forecast: "Vorhersage", logbook: "Logbuch", "chart fnc-de": "Seekarte Deutschland", "chart fnc-nl": "Seekarte Niederlande" };

export function startBoardSetup(active: () => boolean, extras: Extras) {
  const box = $("setup");
  const state = make("ul", { className: "status" });
  const program = programPart();

  async function drawStatus() {
    if (!active()) return;
    const s = await api<System>("system").catch(() => null);
    if (!s) return state.replaceChildren(make("li", { className: "error", textContent: "Keine Verbindung zum Bordserver" }));
    state.replaceChildren(
      ...Object.entries(s.status).map(([name, v]) => {
        const good = v.good ? (v.count ? `${number(v.count)} Sätze, zuletzt ${onDay(v.good)}` : `Stand ${onDay(v.good)}`) : "noch nichts";
        const text = v.progress ? `lädt, ${number(v.progress[0] / 1e6)} von ${number(v.progress[1] / 1e6)} MB` : v.error ? `${v.error} (${good})` : good;
        return make("li", { className: v.error ? "bad" : "" }, make("b", { textContent: NAMES[name] ?? name }), text);
      }),
      make("li", {}, make("b", { textContent: "Programm" }), s.version),
    );
  }
  setInterval(drawStatus, 2000);

  async function draw() {
    let c: Config;
    try {
      c = await api<Config>("config");
    } catch (e) {
      return toast((e as Error).message);
    }
    const save = () => void attempt(api("config", "PUT", c), "Gespeichert").then(draw);
    const value = (v: number, set: (v: number) => void, step: number) => {
      const i = make("input", { type: "number", min: "0", step: String(step), value: String(v) });
      i.onchange = () => Number.isFinite(i.valueAsNumber) && (set(i.valueAsNumber), save());
      return i;
    };
    const check = (v: boolean, set: (v: boolean) => void) => {
      const i = make("input", { type: "checkbox", checked: v });
      i.onchange = () => (set(i.checked), save());
      return i;
    };
    const label = (s: Source) => (s.kind === "tcp" ? `Gateway ${s.address}` : s.kind === "udp" ? `Rundruf auf Port ${s.port}` : "Übungsbetrieb");
    const address = make("input", { type: "text", placeholder: "192.168.1.1:1000", ariaLabel: "Adresse und Port des Gateways" });
    const add = (s: Source) => (c.sources.push(s), save());
    const search = button("Bordnetz absuchen", async () => {
      search.disabled = true;
      search.textContent = "Sucht …";
      await attempt(api<string[]>("discover", "POST").then((l) => (l.length ? (address.value = l[0]) : toast("Kein NMEA gefunden. Adresse und Port stehen in den Einstellungen des Routers"))));
      search.disabled = false;
      search.textContent = "Bordnetz absuchen";
    });
    const repo = make("input", { type: "text", value: c.logbook, placeholder: "git@github.com:Name/Repo.git", ariaLabel: "Repo für das Logbuch" });
    const key = make("textarea", { readOnly: true, rows: 3, hidden: true, ariaLabel: "Schlüssel" });
    // Nach dem Speichern bleibt offen, was offen war
    const open = [...box.querySelectorAll("details[open] > summary")].map((e) => e.textContent);
    box.replaceChildren(
      make("h2", { textContent: "Woher die Daten kommen" }),
      make("p", { className: "hint", textContent: "Antippen zeigt Urheber, Weg und Stand." }),
      ...stand(extras.origins()),
      expertSwitch(),
      ...(!expert() ? [] : [
      make("h2", { textContent: "Einrichten" }),
      part("Instrumente",
      make("ul", { className: "plain" }, ...c.sources.map((s, i) => make("li", {}, label(s), button("✕", () => (c.sources.splice(i, 1), save()), { ariaLabel: `${label(s)} entfernen` })))),
      make("div", { className: "row" }, address, button("Hinzufügen", () => (/^[\w.-]+:\d+$/.test(address.value.trim()) ? add({ kind: "tcp", address: address.value.trim() }) : toast("Form: 192.168.1.1:1000")), { className: "main" })),
      make("div", { className: "row" }, search, ...(c.sources.some((s) => s.kind === "udp") ? [] : [button("Rundruf 10110", () => add({ kind: "udp", port: 10110 }))]), ...(c.sources.some((s) => s.kind === "demo") ? [] : [button("Übungsbetrieb", () => add({ kind: "demo" }))])),
      ),
      part("Alarme",
      field("Tiefe unter, m", "0 = aus", value(c.limits.depth, (v) => (c.limits.depth = v), 0.1)),
      field("Schiff kommt näher als, sm", "", value(c.limits.cpa, (v) => (c.limits.cpa = v), 0.1)),
      field("innerhalb von, min", "", value(c.limits.tcpa, (v) => (c.limits.tcpa = v), 1)),
      field("Wegpunkt erreicht bei, sm", "", value(c.limits.arrival, (v) => (c.limits.arrival = v), 0.01)),
      ),
      part("Seekarten",
      field("Niederlande dazu", "Rund 510 MB", check(c.charts.includes("fnc-nl"), (v) => (c.charts = v ? ["fnc-de", "fnc-nl"] : ["fnc-de"]))),
      field("Erneuern alle, Tage", "Rund 550 MB; 0 = nur auf Knopfdruck", value(c.chartDays, (v) => (c.chartDays = Math.round(v)), 1)),
      button("Karten jetzt laden", () => void attempt(api("charts", "POST"), "Sucht nach neuen Karten")),
      ),
      part("Logbuch und Abgleich",
      field("Von selbst eintragen", "Ablegen, Ankommen und jede Stunde unterwegs", check(c.autoLog, (v) => (c.autoLog = v))),
      make("div", { className: "row" }, repo, button("Speichern", () => ((c.logbook = repo.value.trim()), save()))),
      button("Schlüssel für GitHub zeigen", () => void attempt(api<string>("key").then((k) => ((key.value = k), (key.hidden = false), key.select())))),
      key,
      make("p", { className: "hint", textContent: "Den Schlüssel im Repo unter Settings, Deploy keys eintragen und „Allow write access“ ankreuzen." }),
      ),
      part("Programm und Updates", program),
      part("Verbindungen im Einzelnen", state),
      ]),
    );
    for (const d of box.querySelectorAll("details")) if (open.includes(d.querySelector("summary")!.textContent)) d.open = true;
    void drawStatus();
  }
  return { refresh: () => active() && void draw() };
}

export function startHomeSetup(changed: () => void, extras: Extras) {
  const box = $("setup");
  const draw = () => {
    const a = access();
    const repo = make("input", { type: "text", value: a?.repo ?? "", placeholder: "Name/Repo" });
    const token = make("input", { type: "password", autocomplete: "off", placeholder: a ? "gespeichert" : "github_pat_…" });
    const connect = async () => {
      const next = { repo: repo.value.trim(), token: token.value.trim() || a?.token || "" };
      if (!/^[\w.-]+\/[\w.-]+$/.test(next.repo) || !next.token) return toast("Repo und Zugangsschlüssel fehlen");
      if (!(await attempt(new GithubStore(next).check(), "Verbunden"))) return;
      setAccess(next);
      changed();
      draw();
    };
    box.replaceChildren(
      make("h2", { textContent: "Woher die Daten kommen" }),
      make("p", { className: "hint", textContent: "Antippen zeigt Urheber, Weg und Stand." }),
      ...stand(extras.origins()),
      expertSwitch(),
      ...(!expert() ? [] : [
      make("h2", { textContent: "Abgleich mit dem Boot" }),
      make("p", {}, a ? `Verbunden mit ${a.repo}. Routen und Logbuch sind auf allen Geräten gleich.` : "Mit einem Zugangsschlüssel von GitHub zeigt diese Seite dasselbe Logbuch und dieselben Routen wie der Plotter an Bord."),
      field("Privates Repo", "", repo),
      field("Zugangsschlüssel", "", token),
      make("div", { className: "row" }, button("Verbinden", () => void connect(), { className: "main" }), ...(a ? [button("Trennen", () => (setAccess(null), changed(), draw()))] : [])),
      make("p", { className: "hint" }, "Auf GitHub unter Settings, Developer settings, Fine-grained tokens anlegen: nur dieses eine Repo, Recht „Contents: Read and write“. Der Schlüssel bleibt in diesem Browser. Auf fremden Geräten nicht eintragen."),
      ]),
    );
  };
  return { refresh: draw };
}

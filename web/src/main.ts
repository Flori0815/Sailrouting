import "./style.css";
import { Client } from "./client.ts";
import { $, attempt, toast } from "./dom.ts";
import { Glyphs } from "./glyphs.ts";
import { startBrief } from "./brief.ts";
import { expertSwitch, onExpert } from "./expert.ts";
import { startFreshness } from "./freshness.ts";
import { fromLink } from "./link.ts";
import { startLive } from "./live.ts";
import type { System } from "./origins.ts";
import { startLog } from "./log.ts";
import { offer } from "./offer.ts";
import { ONLINE, Sheet, type ChartSource } from "./map.ts";
import { adopt, lastPoints, startPlanner } from "./planner.ts";
import { startBoardSetup, startHomeSetup } from "./setup.ts";
import { startShare } from "./share.ts";
import { startKeys } from "./keys.ts";
import { startLevels } from "./levels.ts";
import { startTouch } from "./touch.ts";
import { startPages } from "./weather-pages.ts";
import { access, api, BoardStore, GithubStore, LocalStore, type Store } from "./sync.ts";

type View = "plan" | "brief" | "drive" | "log" | "setup";
const TITLES: Record<View, string> = { plan: "Planen", brief: "Überblick", drive: "Fahrt", log: "Logbuch", setup: "Boot" };

// Dieselbe Seite läuft auf der Homepage und an Bord. An Bord antwortet der Server
let system = await api<System>("system").then((s) => (s && typeof s === "object" && "status" in s ? s : null), () => null);
const board = system !== null;
document.body.classList.toggle("board", board);

const shelf = (): Store => (board ? new BoardStore() : access() ? new GithubStore(access()!) : new LocalStore());
let store = shelf();
let view: View = "plan";

const points = lastPoints();
const [lat, lon] = [points.map((p) => p.lat), points.map((p) => p.lon)];
const sheet = new Sheet($("map"), points.length ? [Math.min(...lon), Math.min(...lat), Math.max(...lon), Math.max(...lat)] : [9.8, 54, 12.3, 54.9]);

startTouch();
startKeys((by) => sheet.map.panBy([0, by], { duration: 200 }));

/** Karten vom Pi, sonst aus dem Netz */
function charts(s: System | null) {
  const own: ChartSource[] = Object.entries(s?.charts ?? {}).map(([id, c]) => ({
    id,
    tiles: `charts/${id}/{z}/{x}/{y}.png`,
    bounds: (c.bounds?.split(",").map(Number) as ChartSource["bounds"]) ?? ONLINE.find((o) => o.id === id)?.bounds ?? [-180, -85, 180, 85],
    min: Number(c.minzoom ?? 8),
    max: Number(c.maxzoom ?? 16),
  }));
  sheet.useCharts([...ONLINE.filter((o) => !own.some((c) => c.id === o.id)), ...own]);
  return Object.keys(s?.charts ?? {}).join();
}
let known = charts(system);
if (system) {
  const { version } = system;
  // Ist eine Karte fertig geladen, erscheint sie ohne Neustart. Nach einem Update lädt die Seite neu
  setInterval(async () => {
    const s = await api<System>("system").catch(() => null);
    if (!s) return;
    system = s;
    if (s.version !== version) {
      sessionStorage.setItem("fassung", s.version);
      return location.reload();
    }
    if (Object.keys(s.charts).join() !== known) known = charts(s);
  }, 10_000);
}

const client = new Client();
const glyphs = new Glyphs(sheet.map, (p, t) => planner.field(p, t));
const planner = startPlanner({
  sheet,
  client,
  glyphs,
  store: () => store,
  active: () => view === "plan" || view === "brief",
  editing: () => view === "plan",
  changed: () => {
    brief?.draw();
    freshness?.bar();
  },
  onward: () => go("brief"),
  here: () => live?.here() ?? null,
  practice: () => live?.practice() ?? false,
  drive: board
    ? async (name, list, under, stops) => {
        // Von unterwegs: Der erste Punkt liegt schon im Kielwasser, der Fahrplan vom Ablegen gilt weiter
        await api("route", "PUT", { name, points: list, ...(under && list.length > 1 ? { change: true, leg: 1, from: live?.here() ?? list[0] } : { stops }) });
        go("drive");
      }
    : null,
});
const live = board ? startLive({ sheet, client, settings: planner.settings, active: () => view === "drive", adjust: (name, rest) => (go("plan"), planner.adjust(name, rest)), explain: (id) => freshness?.show(id), switched: () => (setup.refresh(), freshness?.bar()) }) : null;

// Stand der Tiefen und des Abgleichs für „Woher kommt das?“
let depths: string | null = null;
void fetch("data/chart.json").then((r) => r.json()).then((c) => (depths = c.date ?? null), () => {});
const synced = { good: null as number | null, error: null as string | null };
const check = () =>
  adopt(store)
    .then(() => (store instanceof GithubStore ? store.check() : undefined))
    .then(
      () => Object.assign(synced, { good: Date.now() / 1000, error: null }),
      (e: Error) => {
        synced.error = e.message;
        throw e;
      },
    )
    .finally(() => freshness?.bar());
const freshness: ReturnType<typeof startFreshness> | null = startFreshness(() => {
  const t = planner.trip();
  const s = system?.status.logbook;
  return {
    now: Date.now() / 1000,
    system,
    sensors: live?.sensors() ?? null,
    forecast: t.forecast,
    invented: t.invented,
    past: t.past,
    depths,
    sync: board ? { on: !!system?.synced, good: s?.good ?? null, error: s?.error ?? null } : { on: access() !== null, ...synced },
  };
});
const pages = startPages(board);
const brief: ReturnType<typeof startBrief> | null = startBrief({
  trip: planner.trip,
  pages: pages.box,
  levels: startLevels({ trip: planner.trip, here: () => live?.here() ?? null, now: () => Date.now() / 1000 }),
  origins: () => freshness!.list(),
  explain: (id) => freshness!.show(id),
  setTime: planner.setTime,
  edit: () => go("plan"),
  ride: board ? () => void planner.ride() : null,
  download: planner.download,
  note: (text) => (store.hasLog ? void attempt(store.add({ type: "ereignis", text }), "Eingetragen") : toast("Erst unter „Boot“ mit dem Logbuch verbinden")),
});
startShare(() => system);
const extras = { origins: () => freshness!.list() };
const log = startLog(() => store, sheet, () => view === "log");
const setup = board
  ? startBoardSetup(() => view === "setup", { ...extras, watch: () => go("drive") })
  : startHomeSetup(() => {
      store = shelf();
      void attempt(check()).then(() => planner.refresh());
    }, extras);
void attempt(check()).then(() => planner.refresh());

function go(next: View) {
  const before = view;
  view = next;
  document.body.dataset.view = next;
  document.querySelectorAll<HTMLButtonElement>("#rail [data-go]").forEach((b) => (b.ariaCurrent = b.dataset.go === next ? "page" : "false"));
  $("title").textContent = TITLES[next];
  $("panel").scrollTop = 0;
  sheet.map.resize();
  if (before === "log" && next !== "log") sheet.set("past", []);
  planner.toggle(next === "plan" || next === "brief", next === "plan");
  brief?.toggle(next === "brief");
  if (next === "brief") void pages.refresh();
  live?.toggle(next === "drive");
  if ((next === "plan" || next === "brief") && before !== next) {
    planner.overview();
    void planner.refresh();
  }
  if (store instanceof GithubStore) store.refresh();
  log.refresh();
  if (next === "setup") setup.refresh();
}
document.querySelectorAll<HTMLButtonElement>("#rail [data-go]").forEach((b) => (b.onclick = () => go(b.dataset.go as View)));

const NIGHT = "sailrouting-nacht";
function night(on: boolean) {
  document.documentElement.dataset.theme = on ? "night" : "day";
  $("night").ariaPressed = String(on);
  sheet.dim(on);
  localStorage.setItem(NIGHT, on ? "1" : "");
}
$("night").onclick = () => night(document.documentElement.dataset.theme !== "night");
night(localStorage.getItem(NIGHT) === "1");
// Bis Dezember 2026 lagen hier Schlüssel für eine Planungshilfe, die es nicht mehr gibt
localStorage.removeItem("sailrouting-hilfe");
$("mode").append(expertSwitch());
onExpert(() => {
  planner.simplify();
  live?.simplify();
  brief?.draw();
  if (view === "setup") setup.refresh();
});
go(board ? "drive" : "plan");

/** Vorschlag aus einem Link, etwa von Claude: erst ansehen, dann übernehmen */
async function linked() {
  if (!location.hash.startsWith("#toern=")) return;
  const { hash } = location;
  history.replaceState(null, "", location.pathname + location.search);
  await attempt(
    (async () => {
      const p = (() => {
        try {
          return fromLink(hash);
        } catch {
          return null;
        }
      })();
      if (!p) throw new Error("Der Link enthält keinen lesbaren Vorschlag");
      go("plan");
      await client.ready;
      await offer(planner.bench, p, (q) => planner.take(q.points, q.departure));
    })(),
  );
}
addEventListener("hashchange", linked);
void linked();
const fresh = sessionStorage.getItem("fassung");
sessionStorage.removeItem("fassung");
if (fresh) toast(`Fassung ${fresh} läuft jetzt`);
if (system?.version === "Entwicklung") toast("Entwicklungsfassung");

import "./style.css";
import { Client } from "./client.ts";
import { $, attempt, toast } from "./dom.ts";
import { Glyphs } from "./glyphs.ts";
import { startLive } from "./live.ts";
import { startLog } from "./log.ts";
import { ONLINE, Sheet, type ChartSource } from "./map.ts";
import { adopt, lastPoints, startPlanner } from "./planner.ts";
import { startBoardSetup, startHomeSetup, type System } from "./setup.ts";
import { access, api, BoardStore, GithubStore, LocalStore, type Store } from "./sync.ts";

type View = "drive" | "plan" | "log" | "setup";

// Dieselbe Seite läuft auf der Homepage und an Bord. An Bord antwortet der Server
const system = await api<System>("system").then((s) => (s && typeof s === "object" && "status" in s ? s : null), () => null);
const board = system !== null;
document.body.classList.toggle("board", board);

const shelf = (): Store => (board ? new BoardStore() : access() ? new GithubStore(access()!) : new LocalStore());
let store = shelf();
let view: View = "plan";

const points = lastPoints();
const [lat, lon] = [points.map((p) => p.lat), points.map((p) => p.lon)];
const sheet = new Sheet($("map"), points.length ? [Math.min(...lon), Math.min(...lat), Math.max(...lon), Math.max(...lat)] : [9.8, 54, 12.3, 54.9]);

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
if (board) {
  // Ist eine Karte fertig geladen, erscheint sie ohne Neustart. Nach einem Update lädt die Seite neu
  setInterval(async () => {
    const s = await api<System>("system").catch(() => null);
    if (!s) return;
    if (s.version !== system.version) return location.reload();
    if (Object.keys(s.charts).join() !== known) known = charts(s);
  }, 30_000);
}

const client = new Client();
const glyphs = new Glyphs(sheet.map, (p, t) => planner.field(p, t));
const planner = startPlanner({
  sheet,
  client,
  glyphs,
  store: () => store,
  active: () => view === "plan",
  here: () => live?.here() ?? null,
  drive: board
    ? async (name, list) => {
        await api("route", "PUT", { name, points: list });
        go("drive");
      }
    : null,
});
const live = board ? startLive({ sheet, client, settings: planner.settings, active: () => view === "drive" }) : null;
const log = startLog(() => store, sheet, () => view === "log");
const setup = board
  ? startBoardSetup(() => view === "setup")
  : startHomeSetup(() => {
      store = shelf();
      void attempt(adopt(store)).then(() => planner.refresh());
    });
void attempt(adopt(store)).then(() => planner.refresh());

function go(next: View) {
  const before = view;
  view = next;
  document.body.dataset.view = next;
  document.querySelectorAll<HTMLButtonElement>("#rail [data-go]").forEach((b) => (b.ariaCurrent = b.dataset.go === next ? "page" : "false"));
  sheet.map.resize();
  if (before === "log" && next !== "log") sheet.set("past", []);
  planner.toggle(next === "plan");
  live?.toggle(next === "drive");
  if (next === "plan" && before !== "plan") {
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
go(board ? "drive" : "plan");
if (board && system.version === "Entwicklung") toast("Entwicklungsfassung");

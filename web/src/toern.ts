/**
 * Der Törnplaner ohne Bildschirm: Claude Code führt ihn selbst aus, darum braucht es keinen Schlüssel.
 * Er liegt gebaut neben der Homepage und rechnet mit demselben Router und derselben Vorhersage.
 *   node toern.mjs                         Regeln, Häfen und Werkzeuge
 *   node toern.mjs <werkzeug> '<json>'     ein Werkzeug ausführen, siehe pilot.ts
 */
import "./zone.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import init, { Router } from "./pkg/router.js";
import { BOAT, digest, PORTS, run, TOOLS, type Bench, type Proposal } from "./pilot.ts";
import { toLink } from "./link.ts";
import { DEFAULTS } from "./plan.ts";
import { judge, VERDICTS, type Trip } from "./trip.ts";
import { along } from "./report.ts";
import type { ForecastIndex, Plan, Pos, Settings } from "./types.ts";

const HOME = "https://flori0815.github.io/Sailrouting/";
/** Adresse oder Ordner mit der gebauten Seite */
const base = process.env.TOERN_BASE ?? HOME;
const store = join(tmpdir(), `obrigado-toern-${process.getuid?.() ?? 0}`);

/** Mit `key` nur einmal laden. curl, weil es überall den eingestellten Proxy benutzt */
function load(path: string, key = ""): Buffer {
  if (!/^https?:/.test(base)) return readFileSync(join(base, path));
  const kept = join(store, `${key}-${path.replaceAll("/", "_")}`);
  if (key && existsSync(kept)) return readFileSync(kept);
  const body = execFileSync("curl", ["-fsSL", "--retry", "2", "-m", "60", new URL(path, base).href], { maxBuffer: 1e8 });
  if (key) {
    mkdirSync(store, { recursive: true, mode: 0o700 });
    writeFileSync(`${kept}.${process.pid}`, body);
    renameSync(`${kept}.${process.pid}`, kept);
  }
  return body;
}
const unzip = (b: Buffer) => new Uint8Array(b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b);

async function start(settings: Settings, proposed: (p: Proposal, plan: Plan, trip: Trip) => void): Promise<Bench> {
  const forecast: ForecastIndex = JSON.parse(load("forecast/index.json").toString());
  const meta = load("data/chart.json").toString();
  await init({ module_or_path: new Uint8Array(load("toern.wasm")) });
  const router = new Router(load("data/polar.json").toString(), meta, unzip(load("data/chart.bin.gz", JSON.parse(meta).date)));
  for (const [name, grid] of Object.entries(forecast.grids)) router.add(name, JSON.stringify(grid), unzip(load(`forecast/${name}.bin.gz`, String(forecast.made))));
  const end = Math.min(...["wind", "waves", "current"].map((kind) => Math.max(...Object.entries(forecast.grids).filter(([n]) => n.startsWith(kind)).map(([, g]) => g.start + 3600 * g.hours.at(-1)!))).filter(Number.isFinite));
  const now = () => Date.now() / 1000;
  const trip = (): Trip => ({ name: "", points: [], names: [], zones: 0, departure: now(), settings, plan: null, legs: [], goal: null, error: "", busy: false, forecast, end, invented: false });
  const plan = (points: Pos[], departure: number, brief: boolean): Plan => JSON.parse(router.plan(JSON.stringify({ points, departure, settings, zones: [], brief })));
  return {
    trip,
    here: () => null,
    now,
    field: async (places, time) => router.field(places, time),
    // Der Router meldet Fehler als Text
    plan: async (...a) => {
      try {
        return plan(...a);
      } catch (e) {
        throw new Error(String(e));
      }
    },
    propose: async (p) => {
      const r = plan(p.points, p.departure, false);
      proposed(p, r, { ...trip(), points: p.points, plan: r });
    },
  };
}

async function main([name, json = "{}", limits = "{}"]: string[]) {
  if (!name) {
    console.log(`${BOAT.replace("Du arbeitest in ihrem Törnplaner.", "Du rechnest mit ihrem Törnplaner.")}\n\n${PORTS}\n\nWerkzeuge, Aufruf: node toern.mjs <name> '<json>' ['<grenzen als json>']`);
    for (const t of TOOLS) console.log(`\n${t.name}: ${t.description}\n${JSON.stringify(t.schema)}`);
    return console.log(`\nGrenzen, wenn die Crew andere nennt, zum Beispiel '{"maxWind":20}'. Voreinstellung:\n${JSON.stringify(DEFAULTS)}`);
  }
  const own = JSON.parse(limits);
  const wrong = Object.keys(own).filter((k) => !(k in DEFAULTS));
  if (wrong.length) throw new Error(`Diese Grenzen gibt es nicht: ${wrong.join(", ")}`);
  let out: unknown;
  const bench = await start({ ...DEFAULTS, ...own, limits: { ...DEFAULTS.limits, ...own.limits } }, (p, plan, trip) => {
    const { level, reasons } = judge(trip, Date.now() / 1000, along(trip.forecast?.reports ?? {}, plan.samples.map((s) => s.pos)).warnings.length);
    out = {
      link: toLink(HOME, p),
      verdict: VERDICTS[level],
      reasons,
      ...digest(plan, trip, true),
      // Dieselbe Form wie eine gespeicherte Route im Logbuch-Repo
      saved_route: { id: crypto.randomUUID().slice(0, 8), name: p.title, points: p.points.map(({ lat, lon }) => ({ lat, lon })), zones: [] },
    };
  });
  const got = await run(bench, name, JSON.parse(json), (t) => console.error(t));
  console.log(JSON.stringify(out ?? got, null, 1));
}
main(process.argv.slice(2)).catch((e) => {
  console.error(`Fehler: ${e.message}`);
  process.exit(1);
});

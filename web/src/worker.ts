import init, { Router } from "./pkg/router.js";
import { needed } from "./detail.ts";
import { flatten, invent, isPast, type Layer, type Stage } from "./weather.ts";
import type { Answer, ForecastIndex, Grid, Job } from "./types.ts";

const base = new URL("../", self.location.href);
const answer = (a: Answer) => postMessage(a);

async function load(path: string): Promise<ArrayBuffer> {
  // Die Vorhersage wechselt alle paar Stunden unter gleichem Namen
  const r = await fetch(new URL(path, base), { cache: "no-cache" });
  if (!r.ok) throw new Error(`${path} fehlt (${r.status})`);
  return r.arrayBuffer();
}

async function unzip(path: string): Promise<Uint8Array> {
  const raw = new Uint8Array(await load(path));
  // Manche Server entpacken .gz schon unterwegs
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw;
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const text = async (path: string) => new TextDecoder().decode(await load(path));

/** Raster in den Router geben; bei erfundenem Strom bleibt davon nur, wo Wasser ist. Vergangenen Strom gibt es nicht */
async function add(router: Router, name: string, grid: Grid, play: Stage | null): Promise<Grid> {
  let layer: Layer = { meta: grid, data: await unzip(`forecast/${name}.bin.gz`) };
  if (isPast(play)) layer = flatten({ current: "none", drift: 0, set: 0, start: play.start - 86_400 }, layer);
  else if (play && play.current !== "forecast") layer = flatten(play, layer);
  router.add(name, JSON.stringify(layer.meta), layer.data);
  return layer.meta;
}

/** Feine Raster, die noch nicht geladen sind */
let open: Record<string, Grid> = {};
let detail: (names: string[]) => Promise<void> = async () => {};

async function start(play: Stage | null): Promise<Router> {
  const [, polar, meta, chart, index] = await Promise.all([init(), text("data/polar.json"), text("data/chart.json"), unzip("data/chart.bin.gz"), text("forecast/index.json")]);
  const router = new Router(polar, meta, chart);
  const forecast: ForecastIndex = JSON.parse(index);
  const made: Record<string, Layer> = isPast(play) ? play.layers : play ? invent(play) : {};
  if (play) forecast.grids = Object.fromEntries(Object.entries(forecast.grids).filter(([name]) => name.startsWith("current")));
  await Promise.all(
    Object.entries(forecast.grids)
      .filter(([, grid]) => !grid.detail)
      .map(([name, grid]) => add(router, name, grid, play)),
  );
  open = Object.fromEntries(Object.entries(forecast.grids).filter(([, grid]) => grid.detail));
  const loading = new Map<string, Promise<void>>();
  detail = async (names) => {
    const work = (name: string) =>
      add(router, name, forecast.grids[name], play).then(
        () => void delete open[name],
        // Dann gilt das gröbere, und die nächste Anfrage versucht es wieder
        (e) => void (loading.delete(name), console.warn(`${name}: ${e}`)),
      );
    await Promise.all(names.map((n) => loading.get(n) ?? (loading.set(n, work(n)), loading.get(n)!)));
  };
  for (const [name, { meta, data }] of Object.entries(made)) {
    router.add(name, JSON.stringify(meta), data);
    forecast.grids[name] = meta;
  }
  answer({ kind: "ready", forecast });
  return router;
}

// Die erste Nachricht sagt, mit welchem Wetter
let router: Promise<Router> | null = null;

self.onmessage = async ({ data }: MessageEvent<Job | Stage | null>) => {
  if (!router) {
    router = start(data as Stage | null);
    router.catch((e) => answer({ kind: "failed", error: String(e?.message ?? e) }));
    return;
  }
  // Der Ladefehler ist schon gemeldet, damit enden auch die offenen Fragen
  const r = await router.catch(() => null);
  if (!r || !data || !("id" in data)) return;
  if (data.kind === "field") {
    // In der Übersicht reicht das grobe Raster, erst nah dran lohnt das feine
    const fine = needed(open, data.places, 6);
    if (fine.length) await detail(fine);
    answer({ id: data.id, kind: "field", values: r.field(data.places, data.time) });
    return;
  }
  if (data.kind === "target") {
    const w = data.wind;
    answer({ id: data.id, kind: "target", target: JSON.parse(r.target(w.tws, w.gust, w.twa, w.hs, w.tp, w.waves, JSON.stringify(w.limits))) });
    return;
  }
  const fine = needed(open, data.request.points.flatMap((p) => [p.lat, p.lon]));
  if (fine.length) await detail(fine);
  try {
    answer({ id: data.id, kind: "plan", plan: JSON.parse(r.plan(JSON.stringify(data.request))) });
  } catch (e) {
    answer({ id: data.id, kind: "plan", error: String(e) });
  }
};

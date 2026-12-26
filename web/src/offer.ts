/** Vorschlag aus einem Link: ansehen, dann übernehmen. Die Zahlen rechnet der Router hier selbst */
import { $, button, make, toast } from "./dom.ts";
import type { Bench, Proposal } from "./pilot.ts";
import { duration, number } from "./plan.ts";
import { along } from "./report.ts";
import { judge, span, VERDICTS } from "./trip.ts";

export async function offer(bench: Pick<Bench, "trip" | "plan">, p: Proposal, take: (p: Proposal) => void) {
  const box = $("offer");
  const close = () => ((box.hidden = true), box.replaceChildren());
  const r = await bench.plan(p.points, p.departure, false).catch((e: Error) => {
    throw new Error(`Für den Vorschlag gibt es keine Route: ${e.message}`);
  });
  const t = bench.trip();
  const { level, reasons } = judge({ ...t, points: p.points, plan: r }, Date.now() / 1000, t.invented ? 0 : along(t.forecast?.reports ?? {}, r.samples.map((s) => s.pos)).warnings.length);
  const list = (title: string, items: string[]) => (items.length ? [make("h3", { textContent: title }), make("ul", {}, ...items.map((t) => make("li", { textContent: t })))] : []);
  box.replaceChildren(
    make("small", { textContent: "Vorschlag" }),
    make("h2", { textContent: p.title }),
    make("p", {}, p.points.map((q) => q.name).join(" → "), make("br"), make("b", { textContent: span(r) }), make("br"), `${duration(r.arrival - r.departure)}, ${number(r.distance, 1)} sm, Wind bis ${number(r.maxWind)} kn, Böen ${number(r.maxGust)} kn, Wellen bis ${number(r.maxHs, 1)} m`),
    make("div", { className: `verdict ${level}` }, make("b", { textContent: VERDICTS[level] }), ...reasons.slice(0, 2).map((t) => make("span", { textContent: t }))),
    ...list("Warum", p.why),
    ...list("Darauf achten", p.risks),
    make("div", { className: "row" }, button("Übernehmen", () => (close(), take(p), toast("Übernommen, der Router rechnet")), { className: "main" }), button("Verwerfen", close)),
  );
  box.hidden = false;
  box.scrollIntoView({ block: "start" });
}

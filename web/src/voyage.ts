/** Unterwegs: Plan gegen Stand. Der Plan vom Ablegen liegt auf dem Pi, die Erwartung rechnet der Router ab der eigenen Position */
import { kmOf, placeAt } from "./canal.ts";
import type { Client } from "./client.ts";
import { heading, same } from "./course.ts";
import { attempt, button, make, renew } from "./dom.ts";
import type { Snapshot } from "./live.ts";
import { nameAt } from "./places.ts";
import { at, bearing, number, SAILS } from "./plan.ts";
import { ahead, rows, signed, verdict, type Ahead, type Row } from "./schedule.ts";
import { api } from "./sync.ts";
import { dark, miles } from "./trip.ts";
import type { Settings } from "./types.ts";

/** So oft rechnet er neu, s */
const EVERY = 120;

export function startVoyage({ client, settings }: { client: Client; settings: () => Settings }, last: () => Snapshot | null) {
  let next: Ahead[] = [];
  /** Wofür `next` gilt, und wann es gerechnet wurde */
  let key = "";
  let done = -Infinity;
  let busy = false;
  let trouble = "";
  let weather = 0;

  const route = () => last()?.route ?? null;
  const index = (r: NonNullable<Snapshot["route"]>) => r.stops.length + r.leg - r.points.length;
  const id = (r: NonNullable<Snapshot["route"]>) => JSON.stringify([r.name, r.leg, r.points.length, r.points.at(-1), r.stops.length]);

  async function expect() {
    const s = last();
    const r = route();
    const pos = s?.values.pos;
    if (busy || !s || !r?.stops.length || !pos || r.done) return;
    const now = id(r);
    if (now === key && performance.now() - done < EVERY * 1000) return;
    busy = true;
    try {
      weather = (await client.ready).made;
      const points = [pos, ...r.points.slice(r.leg)].filter((p, i, all) => !i || !same(p, all[i - 1]));
      const first = r.stops[0];
      // Noch am Steg: Los geht es zur geplanten Zeit, frühestens jetzt
      const waiting = index(r) <= 1 && (s.values.sog ?? 0) < 1 && miles(pos, first.pos) < 0.2;
      const departure = Math.round(waiting && first.due ? Math.max(s.time, first.due) : s.time);
      const plan = await client.plan({ points, departure, settings: settings(), zones: [], fixed: true, atSea: true, brief: false });
      next = ahead(plan, [pos, ...r.points.slice(r.leg)]);
      trouble = "";
    } catch (e) {
      next = [];
      trouble = (e as Error).message;
    } finally {
      [key, done, busy] = [now, performance.now(), false];
    }
  }
  setInterval(() => void expect(), 1000);

  /** Stand aller Abschnitte; kann der Router nicht rechnen, zählt für das Ziel die jetzige Fahrt */
  function table(): Row[] {
    const [s, r] = [last(), route()];
    if (!s || !r?.stops.length) return [];
    const list = rows(r.stops, r.done ? r.stops.length : index(r), key === id(r) ? next : []);
    const goal = list.at(-1)!;
    if (goal.time === null && trouble && s.steer?.arrival) Object.assign(goal, { time: s.steer.arrival, late: goal.due === null ? null : s.steer.arrival - goal.due });
    return list;
  }

  function headline(list: Row[]): (Node | string)[] {
    const goal = list.at(-1)!;
    const arrival = goal.time === null ? "" : `${goal.state === "done" ? "Am Ziel" : "Ankunft"} ${at(goal.time)}${goal.due !== null && Math.abs(goal.late!) >= 180 ? ` statt ${at(goal.due)}` : ""}`;
    return [make("b", { textContent: goal.late === null ? (goal.time === null ? "Ankunft wird gerechnet …" : arrival) : verdict(goal.late) }), ...(goal.late === null ? [] : [make("span", { textContent: arrival })])];
  }
  /** Nur was anders ist als geplant oder über den eigenen Grenzen liegt */
  function notes(r: Row): string[] {
    return [
      r.sail && r.planned && r.sail !== r.planned ? `${SAILS[r.sail]?.name ?? r.sail} statt ${SAILS[r.planned]?.name ?? r.planned}` : "",
      r.gust > settings().maxWind ? `Böen ${number(r.gust)} kn` : "",
    ].filter(Boolean);
  }

  let box: HTMLDialogElement | null = null;
  const body = make("div", { className: "sheet-page", tabIndex: 0 });
  function open() {
    if (box) return;
    box = make("dialog", { className: "full-sheet voyage", ariaLabel: "Plan und Stand" });
    box.append(make("header", {}, make("h2", { textContent: "Plan und Stand" }), make("small", { textContent: route()?.name ?? "" }), button("Schließen", () => box!.close())), body);
    box.onclose = () => (box!.remove(), (box = null));
    drawSheet();
    document.body.append(box);
    box.showModal();
    body.querySelector(".now")?.scrollIntoView({ block: "center" });
  }
  function drawSheet() {
    const list = table();
    if (!list.length) return box?.close();
    const goal = list.at(-1)!;
    const late = goal.time !== null && goal.state !== "done" && dark(goal.time, goal.pos) && !(goal.due !== null && dark(goal.due, goal.pos));
    const changed = list.some((r) => r.due === null) && list.some((r) => r.due !== null);
    // Im Kanal zählen Schleusen und Liegeplätze, nicht jeder Kilometer
    const shown = list.filter((r, i) => r.state === "now" || i === 0 || r === goal || kmOf(r.pos) === null || placeAt(r.pos) !== undefined);
    const name = (r: Row, i: number) => {
      const place = nameAt(r.pos) ?? placeAt(r.pos);
      const km = kmOf(r.pos);
      if (i && km !== null) return `${place ?? "Kanal"} · km ${number(km, km % 1 > 0.05 && km % 1 < 0.95 ? 1 : 0)}`;
      if (!i) return place ?? "Ablegen";
      const way = `${bearing(heading(shown[i - 1].pos, r.pos))} · ${number(miles(shown[i - 1].pos, r.pos), 1)} sm`;
      return place ? `${place} · ${way}` : way;
    };
    renew(
      body,
      make("p", { className: "lead" }, ...headline(list)),
      late ? make("p", { className: "warn", textContent: "Ankunft im Dunkeln, anders als geplant." }) : "",
      make("table", {}, make("thead", {}, make("tr", {}, ...["", "Abschnitt", "Plan", "Jetzt", ""].map((t) => make("th", { textContent: t })))), make("tbody", {}, ...shown.map((r, i) =>
        make("tr", { className: r.state === "next" ? "" : r.state },
          make("td", { textContent: r.state === "done" ? "✓" : r.state === "now" ? "▶" : "", ariaLabel: { done: "erledigt", now: "jetzt", next: "kommt" }[r.state] }),
          make("td", {}, name(r, i), ...notes(r).map((t) => make("small", { textContent: t }))),
          make("td", { textContent: r.due === null ? "–" : at(r.due) }),
          make("td", { textContent: r.time === null ? "–" : at(r.time) }),
          make("td", { className: (r.late ?? 0) >= 900 ? "late" : "", textContent: r.late === null ? "" : signed(r.late) }),
        )))),
      make("p", { className: "hint", textContent: trouble ? `Der Router kann den Rest gerade nicht rechnen (${trouble}). Die Ankunft gilt für die jetzige Fahrt.` : goal.state === "done" ? "Der Vergleich steht im Logbuch." : `„Plan“ ist der Stand beim Ablegen. „Jetzt“ rechnet der Router alle ${EVERY / 60} min ab eurer Position, mit dem Wetter, das um ${weather ? at(weather) : "–"} geholt wurde.${changed ? " An Punkten, die unterwegs dazukamen, gibt es keine geplante Zeit." : ""}` }),
      goal.state !== "done" && next.length ? make("div", { className: "row" }, button("Ab hier neu vergleichen", () => void again())) : "",
    );
  }
  async function again() {
    const r = route();
    if (!r || key !== id(r)) return;
    await attempt(api("route/stops", "PUT", r.stops.slice(index(r)).map((s, i) => ({ pos: s.pos, due: next[i]?.time ?? null, sail: next[i]?.sail ?? null }))), "Verglichen wird ab jetzt mit diesem Stand");
  }

  return {
    /** Ein Satz über allem, antippen zeigt die Abschnitte */
    line(): HTMLElement | null {
      if (box) drawSheet();
      const list = table();
      if (!list.length) return null;
      return make("button", { type: "button", className: "lead", onclick: open }, ...headline(list));
    },
    arrival: () => table().at(-1)?.time ?? null,
  };
}

/** Wasserstand an den Pegeln des BSH: Rechnen und Anzeigen. Alle Höhen in cm über Kartennull */
import { button, make } from "./dom.ts";
import { ago } from "./origins.ts";
import { at, number, onDay } from "./plan.ts";
import type { Trip } from "./trip.ts";
import type { Gauge, Levels, Pos } from "./types.ts";
import { miles } from "./trip.ts";

export interface Height {
  cm: number;
  /** cm je Stunde */
  trend: number;
  from: "gemessen" | "Vorhersage" | "nur Tide";
}

/** Zwischen Hoch- und Niedrigwasser als halbe Kosinuswelle, dazwischen linear. `null`: weiß keiner */
export function height(g: Gauge, time: number): Height | null {
  const value = (t: number): number | null => {
    if (g.cm) {
      const x = (t - g.start!) / g.step!;
      const i = Math.min(Math.floor(x), g.cm.length - 2);
      const [a, b] = [g.cm[i], g.cm[i + 1]];
      if (x >= 0 && x <= g.cm.length - 1 && a != null && b != null) return a + (x - i) * (b - a);
    }
    const i = (g.tides ?? []).findIndex((e) => e[0] >= t);
    if (i < 1) return null;
    const [[t0, , a], [t1, , b]] = [g.tides![i - 1], g.tides![i]];
    // Fehlt ein Ereignis dazwischen, wäre die Welle erfunden
    return t1 - t0 > 9 * 3600 ? null : a + ((b - a) * (1 - Math.cos((Math.PI * (t - t0)) / (t1 - t0)))) / 2;
  };
  const cm = value(time);
  if (cm === null) return null;
  const [before, after] = [value(time - 900), value(time + 900)];
  const curve = g.cm && time <= g.start! + g.step! * (g.cm.length - 1);
  const next = g.tides?.find((e) => e[0] >= time);
  return {
    cm,
    trend: before === null || after === null ? 0 : (after - before) * 2,
    from: g.measured && time <= g.measured[0] ? "gemessen" : curve || next?.[3] ? "Vorhersage" : "nur Tide",
  };
}

export const nearest = (l: Levels, p: Pos, within = Infinity) =>
  l.gauges
    .map((gauge) => ({ gauge, distance: miles(gauge, p) }))
    .filter((g) => g.distance <= within)
    .sort((a, b) => a.distance - b.distance)[0] ?? null;

/** „0,5 m unter Karte“: So weit weicht die Tiefe von der Seekarte ab */
export const words = (cm: number) => (Math.abs(cm) < 5 ? "wie in der Karte" : `${number(Math.abs(cm) / 100, 1)} m ${cm < 0 ? "flacher" : "tiefer"}`);
/** Was in der Liste steht: der Stand jetzt, sonst das nächste Hoch- oder Niedrigwasser */
export function short(g: Gauge, time: number): string {
  const h = height(g, time);
  const next = g.tides?.find((e) => e[0] >= time);
  return h ? `${words(h.cm)}, ${arrow(h)}` : next ? `${next[1]} ${at(next[0])}: ${words(next[2])}` : "reicht nicht so weit";
}
const arrow = (h: Height) => (h.trend > 4 ? "steigt" : h.trend < -4 ? "fällt" : "steht");
/** Ab hier zählt es für den Tiefgang */
export const LOW = -20;
/** So weit darf der Pegel weg sein, sm */
const NEAR = 8;

export interface Stop {
  place: string;
  when: string;
  time: number;
  gauge: Gauge | null;
  distance: number;
  height: Height | null;
}
/** Ablegen, Zwischenpunkte und Ankunft mit dem nächsten Pegel */
export function stops(l: Levels, t: Pick<Trip, "points" | "names" | "plan">): Stop[] {
  const p = t.plan!;
  return t.points.map((pos, i) => {
    const last = i === t.points.length - 1;
    const time = i === 0 ? p.departure : last ? p.arrival : p.samples.reduce((a, s) => (miles(s.pos, pos) < miles(a.pos, pos) ? s : a)).time;
    const near = nearest(l, pos, NEAR);
    return { place: t.names[i] ?? `Punkt ${i + 1}`, when: i === 0 ? "Ablegen" : last ? "Ankunft" : "Vorbei", time, gauge: near?.gauge ?? null, distance: near?.distance ?? 0, height: near && height(near.gauge, time) };
  });
}

/** Kurve von einem Tag: gemessen durchgezogen, Vorhersage gestrichelt */
function curve(g: Gauge, now: number, wide: number) {
  const [left, right, top, tall] = [40, 12, 14, 170];
  const start = now - 12 * 3600;
  const end = Math.min(now + 48 * 3600, Math.max(g.cm ? g.start! + g.step! * (g.cm.length - 1) : 0, g.tides?.at(-1)?.[0] ?? 0));
  const line = Array.from({ length: Math.max(0, Math.floor((end - start) / 900) + 1) }, (_, i) => start + 900 * i).flatMap((t) => {
    const h = height(g, t);
    return h ? [{ t, ...h }] : [];
  });
  if (line.length < 2) return null;
  const range = Math.max(...line.map((p) => p.cm), 20) - Math.min(...line.map((p) => p.cm), 0);
  const unit = [20, 50, 100, 200].find((u) => range / u <= 5) ?? 200;
  const [low, high] = [Math.floor(Math.min(...line.map((p) => p.cm), 0) / unit) * unit, Math.ceil(Math.max(...line.map((p) => p.cm), 20) / unit) * unit];
  const x = (t: number) => left + ((wide - left - right) * (t - start)) / (end - start);
  const y = (cm: number) => top + (tall * (high - cm)) / (high - low);
  const path = (part: typeof line) => (part.length > 1 ? `M${part.map((p) => `${x(p.t).toFixed(1)},${y(p.cm).toFixed(1)}`).join("L")}` : "");
  const split = line.findLastIndex((p) => p.from === "gemessen");
  const steps = Array.from({ length: (high - low) / unit + 1 }, (_, i) => low + i * unit);
  const zone = new Date(now * 1000).getTimezoneOffset() * 60;
  const every = wide < 500 ? 12 : 6;
  const times: number[] = [];
  for (let t = Math.ceil((start - zone) / 3600 / every) * every * 3600 + zone; t <= end; t += every * 3600) times.push(t);
  const figure = make("div", { className: "chart" });
  figure.innerHTML = `<svg viewBox="0 0 ${wide} ${top + tall + 22}" width="${wide}" height="${top + tall + 22}" role="img" aria-label="Wasserstand über der Zeit">
    ${steps.map((s) => `<path class="${s ? "grid" : "zero"}" d="M${left},${y(s)}H${wide - right}"/><text x="${left - 5}" y="${y(s) + 4}" text-anchor="end">${number(s / 100, 1)}</text>`).join("")}
    ${times.map((t) => `<text x="${x(t).toFixed(1)}" y="${top + tall + 16}" text-anchor="middle">${at(t)}</text>`).join("")}
    <path class="wind" d="${path(line.slice(0, split + 1))}"/><path class="gust" d="${path(line.slice(Math.max(0, split)))}"/>
    <path class="cursor" d="M${x(now)},${top}V${top + tall}"/><text x="${x(now) + 4}" y="${top + 9}">jetzt</text></svg>`;
  const tip = make("div", { className: "tip", hidden: true });
  figure.onpointermove = figure.onpointerdown = (e) => {
    const t = start + ((e.clientX - figure.getBoundingClientRect().left - left) * (end - start)) / (wide - left - right);
    const p = line.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
    tip.hidden = false;
    tip.replaceChildren(make("b", { textContent: onDay(p.t) }), make("span", { textContent: `${number(p.cm / 100, 2)} m über Kartennull` }), make("span", { textContent: `${p.from}, ${arrow(p)}` }));
    tip.style.left = `${Math.max(0, Math.min(wide - 190, x(p.t) + 10))}px`;
  };
  figure.onpointerleave = (e) => e.pointerType === "mouse" && (tip.hidden = true);
  figure.append(tip);
  return figure;
}

export interface Host {
  trip: () => Trip;
  here: () => Pos | null;
  now: () => number;
}
const LAST = "sailrouting-pegel";
/** Am Bildschirm des Pi führt nichts aus der Seite hinaus */
const kiosk = () => location.hostname === "127.0.0.1";

export function startLevels(host: Host) {
  const box = make("section", { id: "levels", className: "card" });
  const levels = () => host.trip().forecast?.levels ?? null;

  function sheet(title: string, note: string, ...content: (Node | string)[]) {
    const dialog = make("dialog", { className: "full-sheet", ariaLabel: title });
    dialog.append(make("header", {}, make("h2", { textContent: title }), make("small", { textContent: note }), button("Schließen", () => dialog.close())), make("div", { className: "sheet-page", tabIndex: 0 }, ...content));
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  }

  function open(g: Gauge) {
    localStorage.setItem(LAST, g.id);
    draw();
    const l = levels()!;
    const now = host.now();
    const h = height(g, now);
    const wide = Math.min(860, innerWidth - 32);
    const coming = (g.tides ?? []).filter((e) => e[0] > now - 3600 && e[0] < now + 3 * 86_400);
    const seen = g.measured;
    sheet(
      g.name,
      `Stand vor ${ago(now - l.made)}`,
      make("p", { className: "level-now" }, make("strong", { textContent: h ? words(h.cm) : "Kein Wert für jetzt" }), h ? ` als in der Seekarte, ${arrow(h)}` : ""),
      ...(seen ? [make("p", { className: "hint", textContent: `Zuletzt gemessen ${onDay(seen[0])}: ${number(seen[1] / 100, 2)} m über Kartennull.` })] : [make("p", { className: "hint", textContent: "Hier gibt es keine Messung im Netz, nur Hoch- und Niedrigwasser. Dazwischen ist die Kurve gerechnet." })]),
      curve(g, now, wide) ?? "",
      make("p", { className: "legend" }, make("span", {}, "Meter über Kartennull"), ...(seen ? [make("span", {}, make("i", { className: "key wind" }), "gemessen")] : []), make("span", {}, make("i", { className: "key gust" }), seen ? "Vorhersage" : "aus Hoch- und Niedrigwasser")),
      ...(coming.length ? [make("table", { className: "tides" }, make("tbody", {}, ...coming.map(([t, kind, cm, wind]) => make("tr", {}, make("td", { textContent: onDay(t) }), make("td", { textContent: kind === "HW" ? "Hochwasser" : "Niedrigwasser" }), make("td", { textContent: `${number(cm / 100, 1)} m` }), make("td", { textContent: wind ? "" : "nur Tide, ohne Wind" })))))] : []),
      ...(l.texts[g.area] ? [make("h3", { textContent: "Vorhersage des BSH" }), make("p", { textContent: l.texts[g.area] })] : []),
      ...(kiosk() ? [] : [make("p", {}, make("a", { href: g.url, target: "_blank", rel: "noopener", textContent: "Neuester Stand beim BSH" }))]),
      make("p", { className: "hint", textContent: "Daten: Bundesamt für Seeschifffahrt und Hydrographie, CC BY 4.0, auf halbe Stunden und Kartennull umgerechnet. Ohne Gewähr." }),
    );
  }

  function all() {
    const l = levels()!;
    const now = host.now();
    const find = make("input", { type: "search", placeholder: "Pegel suchen", ariaLabel: "Pegel suchen" });
    const list = make("div");
    const show = () => {
      const q = find.value.trim().toLowerCase();
      const fit = l.gauges.filter((g) => `${g.name} ${g.area}`.toLowerCase().includes(q));
      const areas = [...new Set(fit.map((g) => g.area))].sort((a, b) => a.localeCompare(b, "de"));
      list.replaceChildren(
        ...areas.flatMap((a) => [
          make("h3", { textContent: a }),
          make("ul", { className: "pages" }, ...fit.filter((g) => g.area === a).sort((x, y) => x.name.localeCompare(y.name, "de")).map((g) => {
            return make("li", {}, make("button", { type: "button", className: "page", onclick: () => (dialog.close(), open(g)) }, make("b", { textContent: g.name }), make("i", { textContent: short(g, now) })));
          })),
        ]),
        ...(fit.length ? [] : [make("p", { textContent: "Keiner gefunden. Dänemark und Schweden stehen nicht dabei." })]),
      );
    };
    find.oninput = show;
    show();
    const dialog = sheet("Alle Pegel", `Stand vor ${ago(now - l.made)}`, find, list);
  }

  function row(title: string, note: string, g: Gauge | null, time: number) {
    const h = g && height(g, time);
    const value = make("i", { className: h && h.cm <= LOW ? "low" : "", textContent: g ? short(g, time) : "kein Pegel in der Nähe" });
    const text = make("span", {}, make("b", { textContent: title }), make("small", { textContent: note }));
    return make("li", {}, g ? make("button", { type: "button", className: "page", onclick: () => open(g) }, text, value) : make("div", { className: "page" }, text, value));
  }

  function draw() {
    const l = levels();
    const t = host.trip();
    const now = host.now();
    const head = make("h2", { textContent: "Wasserstand" });
    if (!l?.gauges.length) return box.replaceChildren(head, make("p", { textContent: "Fehlt gerade. Kommt mit der nächsten Vorhersage." }));
    const rows: HTMLElement[] = [];
    if (t.plan && !t.invented) {
      for (const s of stops(l, t)) rows.push(row(s.place, `${s.when} ${onDay(s.time)}${s.gauge ? `, Pegel ${s.gauge.name}${s.distance >= 1 ? `, ${number(s.distance)} sm` : ""}` : ""}`, s.gauge, s.time));
    } else {
      const here = host.here();
      const g = (here && nearest(l, here, 30)?.gauge) ?? l.gauges.find((x) => x.id === localStorage.getItem(LAST)) ?? l.gauges.find((x) => x.id === "kiel-holtenau") ?? l.gauges[0];
      rows.push(row(g.name, "Jetzt", g, now));
    }
    box.replaceChildren(head, make("p", { className: "hint", textContent: "Verglichen mit der Seekarte. Die Routensuche rechnet ohne Wasserstand, also mit den Tiefen der Karte." }), make("ul", { className: "pages" }, ...rows), button("Alle Pegel", all, { className: "fetch-all" }));
  }
  return { box, draw };
}

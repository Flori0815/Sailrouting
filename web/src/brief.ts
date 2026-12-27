/** Überblick: die ganze Törnvorbereitung auf einer Seite, auch zum Drucken */
import { CANAL } from "./canal.ts";
import { $, button, make } from "./dom.ts";
import { expert } from "./expert.ts";
import { aged } from "./freshness.ts";
import type { Origin } from "./origins.ts";
import { cell, hits } from "./hits.ts";
import { at, bearing, dayOf, duration, GROUPS, moment, number, onDay, SAILS } from "./plan.ts";
import { assess } from "./rating.ts";
import { along, synopsis, type Passage } from "./report.ts";
import { chip, depth, scale, scaleCard } from "./scale.ts";
import { simButton, simLink } from "./sim.ts";
import { besides, judge, nights, refuges, span, summary, sun, VERDICTS, type Trip } from "./trip.ts";
import type { Plan, Sample } from "./types.ts";

export interface Host {
  trip: () => Trip;
  origins: () => Origin[];
  explain: (id?: string) => void;
  /** Zeit auf der Karte zeigen */
  setTime: (t: number) => void;
  edit: () => void;
  /** Nur an Bord */
  ride: (() => void) | null;
  /** Wetterseiten, bleiben beim Neuzeichnen dieselben */
  pages: HTMLElement;
  /** Wasserstand, zeichnet sich selbst */
  levels: { box: HTMLElement; draw: () => void };
  download: () => void;
  /** Ins Logbuch, wenn es eins gibt */
  note: ((text: string) => void) | null;
}

/** Was der Plan nicht weiß und jemand nachsehen muss. Je Törn abgehakt */
const TODO: [string, string, string?][] = [
  ["tide", "Wasserstand an Start und Ziel, siehe „Wasserstand“"],
  ["notices", "Nachrichten für Seefahrer, Schieß- und Sperrgebiete", "https://www.elwis.de"],
  ["chart", "Seekarte entlang der Route: Betonnung, Verkehrstrennung, Kabel"],
  ["port", "Liegeplatz und Einfahrt am Ziel, Brückenzeiten"],
  ["refuge", "Ausweichhafen und Umkehrpunkt besprochen"],
  ["crew", "Einweisung: Westen, Lifelines, Funk, Mensch über Bord"],
  ["engine", "Motor, Diesel, Batterien, Seeventile"],
  ["land", "Jemand an Land kennt Ziel und Ankunftszeit"],
];
const CHECKED = "sailrouting-haken";
const ticks = (): Record<string, string[]> => JSON.parse(localStorage.getItem(CHECKED) ?? "{}");

const card = (title: string, props: Record<string, unknown>, ...children: (Node | string)[]) => make("section", { className: "card", ...props }, make("h2", { textContent: title }), ...children);

export function startBrief(host: Host) {
  const box = $("brief");
  let shown = false;
  let width = 0;

  function headline(t: Trip, p: Plan, warnings: number) {
    const { level, reasons } = judge(t, Date.now() / 1000, warnings);
    const note = host.note;
    return make(
      "header",
      {},
      make("div", { className: "lead" }, make("h1", { textContent: t.names.join(" → ") }), make("p", {}, make("b", { textContent: span(p) }), ` · ${duration(p.arrival - p.departure)} · ${number(p.distance, 1)} sm${t.drawn ? " · selbst gezeichnet" : t.adjusted ? " · von euch angepasst" : ""}`), scale(rated(t))),
      make("div", { className: `verdict ${level}` }, make("b", { textContent: VERDICTS[level] }), ...besides(reasons).map((r) => make("span", { textContent: r })), make("small", { textContent: "Verglichen wird nur mit den Grenzen, die ihr eingestellt habt. Ob ihr fahrt, entscheidet ihr." })),
      make(
        "div",
        { className: "row acts" },
        ...(host.ride && !t.invented ? [button("Diese Route fahren", host.ride, { className: "main" })] : []),
        button("Ändern", host.edit),
        ...(expert() ? [button("GPX für AvNav und Plotter", host.download)] : []),
        button("Drucken", () => print()),
        ...(note && !t.invented ? [button("Ins Logbuch", () => note(summary(t)))] : []),
      ),
    );
  }

  function figures(p: Plan, t: Trip) {
    const most = (get: (s: Sample) => number) => p.samples.reduce((a, s) => (get(s) > get(a) ? s : a));
    const [wind, wave, drift] = [most((s) => s.wind), most((s) => s.hs), most((s) => s.drift)];
    const list: [string, string, string][] = [
      ["Wind bis", `${number(p.maxWind)} kn`, `${at(wind.time)} aus ${bearing(wind.windFrom)}`],
      ["Böen bis", `${number(p.maxGust)} kn`, at(most((s) => s.gust).time)],
      ["Wellen bis", `${number(p.maxHs, 1)} m`, `${at(wave.time)}, alle ${number(wave.tp, 1)} s`],
      ["Strom bis", drift.drift < 0.05 ? "keiner" : `${number(drift.drift, 1)} kn`, drift.drift < 0.05 ? "" : `${at(drift.time)} nach ${bearing(drift.set)}`],
      ["Lage in Böen bis", `${number(p.maxHeel)}°`, `eure Grenze ${number(t.settings.limits.heel)}°`],
      ["Am Wind", `${number(100 * p.upwind)} %`, p.tacks ? `${p.tacks} ${p.tacks === 1 ? "Wende" : "Wenden"}` : "ohne Wende"],
      ["Motor", p.motorHours > 0.02 ? duration(p.motorHours * 3600) : "keiner", ""],
    ];
    return make("div", { className: "figures" }, ...list.map(([name, value, note]) => make("div", {}, make("span", { textContent: name }), make("strong", { textContent: value }), make("small", { textContent: note }))));
  }

  /** Untereinander mit gemeinsamer Zeit: Wind, Wellen, Strom, Segel. Je Größe eine eigene Achse */
  function chart(t: Trip, p: Plan) {
    const wide = Math.max(280, width);
    const [left, right] = [34, 10];
    const x = (s: number) => left + ((wide - left - right) * (s - p.departure)) / (p.arrival - p.departure);
    const all = [...p.samples, { ...p.samples.at(-1)!, time: p.arrival }];
    const nice = (v: number, steps: number[]) => steps.find((s) => s >= v) ?? Math.ceil(v);
    const panels = [
      { name: "Wind und Böen, kn", y: 34, h: 84, top: nice(Math.max(p.maxGust, 10), [10, 20, 30, 40, 50, 60]), limit: t.settings.maxWind, lines: [["gust", (s: Sample) => s.gust], ["wind", (s: Sample) => s.wind]] as const },
      { name: "Wellen, m", y: 146, h: 46, top: nice(Math.max(p.maxHs, 0.5), [0.5, 1, 2, 3, 4, 6, 8]), limit: t.settings.maxHs, lines: [["wave", (s: Sample) => s.hs]] as const },
      { name: "Strom, kn", y: 220, h: 34, top: nice(Math.max(0.5, ...p.samples.map((s) => s.drift)), [0.5, 1, 2, 3, 4, 6]), limit: Infinity, lines: [["flow", (s: Sample) => s.drift]] as const },
    ];
    const bottom = 298;
    const digits = (v: number) => number(v, v % 1 ? 1 : 0);
    const draw = panels.map((q) => {
      const y = (v: number) => q.y + q.h - (q.h * Math.min(v, q.top)) / q.top;
      return `<text x="${left}" y="${q.y - 7}">${q.name}</text>
        ${[0, 0.5, 1].map((f) => `<path class="grid" d="M${left},${y(f * q.top)}H${wide - right}"/>${f === 0.5 && q.h < 50 ? "" : `<text x="${left - 5}" y="${y(f * q.top) + 4}" text-anchor="end">${digits(f * q.top)}</text>`}`).join("")}
        ${q.limit <= q.top ? `<path class="limit" d="M${left},${y(q.limit)}H${wide - right}"/><text class="limit" x="${wide - right}" y="${y(q.limit) + (y(q.limit) - q.y < 14 ? 12 : -4)}" text-anchor="end">eure Grenze</text>` : ""}
        ${q.lines.map(([id, get]) => `<path class="${id}" d="M${all.map((s) => `${x(s.time).toFixed(1)},${y(get(s) || 0).toFixed(1)}`).join("L")}"/>`).join("")}`;
    });
    // Windpfeile und Uhrzeiten, so dicht wie der Platz es zulässt
    const count = Math.max(2, Math.floor((wide - left - right) / 46));
    const arrows = Array.from({ length: count }, (_, i) => p.departure + ((i + 0.5) * (p.arrival - p.departure)) / count).map((time) => {
      const s = p.samples[Math.max(0, p.samples.findLastIndex((o) => o.time <= time))];
      return `<path class="arrow" transform="translate(${x(time).toFixed(1)} 9) rotate(${(s.windFrom + 180).toFixed(0)})" d="M0-7L4 5L0 2L-4 5Z"/>`;
    });
    const hours = [0.5, 1, 2, 3, 6, 12].find((h) => ((p.arrival - p.departure) / 3600 / h) * 48 < wide - left - right) ?? 24;
    const zone = new Date(p.departure * 1000).getTimezoneOffset() * 60;
    const times: number[] = [];
    for (let s = (Math.ceil((p.departure - zone) / 3600 / hours) * hours) * 3600 + zone; s <= p.arrival; s += hours * 3600) times.push(s);
    const figure = make("div", { className: "chart" });
    figure.innerHTML = `<svg viewBox="0 0 ${wide} ${bottom + 20}" width="${wide}" height="${bottom + 20}" role="img" aria-label="Wind, Wellen, Strom und Segel über der Zeit">
      ${nights(p).map(([a, b]) => `<rect class="night" x="${x(a).toFixed(1)}" y="34" width="${Math.max(1, x(b) - x(a)).toFixed(1)}" height="${bottom - 38}"/>`).join("")}
      ${arrows.join("")}${draw.join("")}
      <text x="${left}" y="275">Segel</text>
      ${t.legs.map((l) => `<rect x="${(x(l.start) + 0.5).toFixed(1)}" y="280" width="${Math.max(1, x(l.end) - x(l.start) - 1.5).toFixed(1)}" height="12" rx="2" fill="${GROUPS[SAILS[l.sail].group].color}"/>`).join("")}
      ${times.map((s) => `<path class="grid" d="M${x(s).toFixed(1)},${bottom - 4}v5"/><text x="${x(s).toFixed(1)}" y="${bottom + 14}" text-anchor="middle">${at(s)}</text>`).join("")}
      <path class="cursor" hidden/></svg>`;
    const tip = make("div", { className: "tip", hidden: true });
    const cursor = figure.querySelector(".cursor")!;
    const move = (e: PointerEvent) => {
      const r = figure.getBoundingClientRect();
      const time = Math.min(p.arrival, Math.max(p.departure, p.departure + ((e.clientX - r.left - left) * (p.arrival - p.departure)) / (wide - left - right)));
      const s = moment(p, t.goal!, time);
      cursor.setAttribute("d", `M${x(time)},34V${bottom}`);
      cursor.removeAttribute("hidden");
      tip.hidden = false;
      tip.replaceChildren(make("b", { textContent: onDay(time) }), ...(s.flags & CANAL ? ["Im Nord-Ostsee-Kanal"] : [`Wind ${bearing(s.windFrom)} ${number(s.wind)} kn, Böen ${number(s.gust)}`, `Wellen ${number(s.hs, 1)} m, Strom ${number(s.drift, 1)} kn`, `${s.short ? "Kurze Schläge" : SAILS[s.sail].name}, ${number(s.sog, 1)} kn, Lage ${number(s.heel)}°`]).map((l) => make("span", { textContent: l })));
      tip.style.left = `${x(time) + 230 < wide ? x(time) + 12 : Math.max(0, x(time) - 226)}px`;
      host.setTime(time);
    };
    figure.onpointermove = move;
    figure.onpointerdown = move;
    figure.onpointerleave = (e) => e.pointerType === "mouse" && ((tip.hidden = true), cursor.setAttribute("hidden", ""));
    figure.append(tip);
    const used = [...new Set(t.legs.map((l) => SAILS[l.sail].group))];
    return card(
      "Wetter unterwegs",
      { className: "card wide" },
      figure,
      make("p", { className: "legend" }, make("span", {}, make("i", { className: "key wind" }), "Wind"), make("span", {}, make("i", { className: "key gust" }), "Böen"), ...(nights(p).length ? [make("span", {}, make("i", { className: "sail dark" }), "Dunkel")] : []), ...used.map((g) => make("span", {}, make("i", { className: "sail", style: `background:${GROUPS[g].color}` }), GROUPS[g].name))),
    );
  }

  function report(t: Trip, r: ReturnType<typeof along>) {
    const texts = t.forecast?.reports ?? {};
    if (t.invented) return card("Seewetterbericht", {}, make("p", { textContent: t.past ? "Zu vergangenem Wetter gibt es hier keinen Bericht." : "Zum erfundenen Wetter gibt es keinen Bericht." }));
    if (!texts.coast && !texts.sea && !texts.warning) return card("Seewetterbericht", {}, make("p", {}, "Fehlt gerade. Der Deutsche Wetterdienst sendet ihn auch über Funk und NAVTEX."));
    const show = (p: Passage) => make("div", { className: "passage" }, make("b", { textContent: [p.area, p.when].filter(Boolean).join(", ") }), make("p", { textContent: p.text }));
    const issued = (k: "warning" | "coast" | "sea") => (texts[k] ? onDay(texts[k].issued) : "fehlt");
    return card(
      "Seewetterbericht",
      {},
      make("p", { className: "hint", textContent: `Wortlaut des Deutschen Wetterdienstes. Bericht von ${texts.coast ? issued("coast") : issued("sea")}, Warnungen von ${issued("warning")}. Die Gebiete sind grob nach der Route gewählt.` }),
      ...(texts.warning ? (r.warnings.length ? r.warnings.map((w) => make("div", { className: "verdict look" }, make("b", { textContent: `Warnung ${w.area}` }), make("span", { textContent: w.text }))) : [make("p", { textContent: "Keine Warnung für diese Gebiete." })]) : [make("p", { className: "error", textContent: "Die Warnungen fehlen." })]),
      ...r.coast.map(show),
      ...r.sea.map(show),
      make("details", { className: "full" }, make("summary", { textContent: "Wetterlage und ganzer Bericht" }), make("p", { textContent: synopsis(texts.coast?.text ?? texts.sea?.text) }), ...(["warning", "coast", "sea", "medium"] as const).flatMap((k) => (texts[k] ? [make("pre", { textContent: texts[k].text })] : []))),
    );
  }

  function light(p: Plan) {
    const events = sun(p);
    const night = nights(p).reduce((a, [x, y]) => a + y - x, 0);
    return card(
      "Licht",
      {},
      make("p", { textContent: night < 300 ? "Die ganze Fahrt liegt im Hellen." : night > p.arrival - p.departure - 300 ? "Die ganze Fahrt liegt im Dunkeln." : `${duration(night)} im Dunkeln.` }),
      ...(events.length ? [make("ul", { className: "facts-list" }, ...events.map((e) => make("li", {}, make("b", { textContent: `${e.up ? "Sonnenaufgang" : "Sonnenuntergang"} ${onDay(e.time)}` }), ` Dämmerung ${e.up ? "ab" : "bis"} ${at(e.night)}`)))] : []),
      ...(night > 300 && night < p.arrival - p.departure - 300 ? [make("p", { className: "hint", textContent: `Ankunft ${nights(p).some(([, b]) => b >= p.arrival) ? "im Dunkeln" : "im Hellen"}.` })] : []),
    );
  }

  function harbours(t: Trip, p: Plan) {
    const list = refuges(p, t.points);
    return card(
      "Häfen am Weg",
      {},
      make("p", { className: "hint", textContent: "Bis 10 sm neben der Route, Luftlinie. Ob ihr bei dem Wetter hineinkommt, steht hier nicht." }),
      list.length ? make("ul", { className: "facts-list" }, ...list.map((h) => make("li", {}, make("b", { textContent: h.name }), ` ${number(h.distance, 1)} sm, um ${at(h.time)}`))) : make("p", { textContent: "Keiner aus unserer Liste." }),
    );
  }

  function todo(t: Trip) {
    const id = `${t.name} ${dayOf(t.departure)}`;
    const done = new Set(ticks()[id]);
    const count = make("small", { textContent: `${done.size} von ${TODO.length}` });
    const list = TODO.map(([key, text, link]) => {
      const i = make("input", { type: "checkbox", checked: done.has(key) });
      i.onchange = () => {
        if (i.checked) done.add(key);
        else done.delete(key);
        // Nur die letzten Törns merken
        const all = Object.entries(ticks()).filter(([k]) => k !== id).slice(-9);
        localStorage.setItem(CHECKED, JSON.stringify(Object.fromEntries([...all, [id, [...done]]])));
        count.textContent = `${done.size} von ${TODO.length}`;
      };
      return make("li", {}, make("label", {}, i, make("span", { textContent: text })), ...(link ? [make("a", { href: link, target: "_blank", rel: "noopener", textContent: new URL(link).hostname.replace("www.", "") })] : []));
    });
    const c = card("Selbst nachsehen", {}, make("p", { className: "hint", textContent: "Das weiß der Plan nicht. Die Haken gelten für diesen Törn an diesem Tag, auf diesem Gerät." }), make("ul", { className: "todo" }, ...list));
    c.querySelector("h2")!.append(" ", count);
    return c;
  }

  const rated = (t: Trip) => assess(t.plan!, t.legs, t.settings, t.invented ? null : (t.forecast?.levels ?? null));

  function table(t: Trip) {
    const { legs: how } = rated(t);
    const rows = t.legs.map((l, i) => {
      const wind = l.wind.map((w) => number(w));
      const two = (first: string, ...second: (Node | string)[]) => make("td", {}, first, make("small", {}, ...second));
      const sail = SAILS[l.sail].name;
      // Das neue Segel steht schon darunter
      const what = l.action === sail ? (l.sail === "motor" ? "Motor an" : "Segelwechsel") : l.action.replace(`, ${sail}`, "");
      const row = make(
        "tr",
        { onclick: () => host.setTime(l.start) },
        make("td", { textContent: at(l.start) }),
        two(what, make("i", { className: "sail", style: `background:${GROUPS[SAILS[l.sail].group].color}` }), sail),
        two(l.canal ? "" : bearing(l.heading), `${number(l.distance, 1)} sm`),
      );
      const h = l.canal ? null : hits(t.plan!, l.first, (t.legs[i + 1]?.first ?? t.plan!.samples.length) - 1);
      row.append(
        ...(h
          ? [
              cell(h.wind, `${wind[0] === wind[1] ? wind[0] : wind.join("–")} kn, Bö ${number(l.gust)}`),
              cell(h.waves, `${number(l.hs, 1)} m`),
              cell(h.current, h.current ? `${number(h.current.strength, 1)} kn` : "keiner"),
            ]
          : [make("td"), make("td"), make("td")]),
      );
      row.append(make("td", {}, chip(how[i]), make("small", {}, depth(how[i]))), make("td", {}, l.canal ? "" : simButton(simLink(t.names.join(" → "), t.plan!, t.legs, i))));
      return row;
    });
    return card(
      "Schlag für Schlag",
      { className: "card wide legs" },
      make("p", { className: "hint", textContent: "„Ansehen“ zeigt den Abschnitt im SailSim: Wind, Wellen und Strom wie vorhergesagt und wie sich das Boot darin verhält. Die Pfeile zeigen, von wo Wind, Wellen und Strom das Boot treffen: Der Bug zeigt nach oben, der Winkel zählt vom Bug aus." }),
      make("div", { className: "scroll" }, make("table", {}, make("thead", {}, make("tr", {}, ...["Zeit", "Manöver, Segel", "Kurs", "Wind", "Wellen", "Strom", "Skala, Tiefe", "SailSim"].map((h) => make("th", { textContent: h })))), make("tbody", {}, ...rows, make("tr", {}, make("td", { textContent: at(t.plan!.arrival) }), make("td", { textContent: "Ankunft", colSpan: 7 }))))),
    );
  }

  function sources() {
    const wanted = ["wind", "waves", "current", "levels", "report", "chart", "depths", "polar"];
    return card(
      "Stand der Daten",
      {},
      make("ul", { className: "facts-list stand" }, ...host.origins().filter((o) => wanted.includes(o.id)).map((o) => make("li", {}, button(o.name, () => host.explain(o.id), { className: "link" }), make("span", {}, make("i", { className: `dot ${o.state}` }), aged(o))))),
    );
  }

  function draw() {
    if (!shown) return;
    const t = host.trip();
    host.levels.draw();
    // Abmessung vor dem Leeren: Der Überblick zeichnet sein Bild in Bildpunkten
    width = Math.floor(box.clientWidth - (box.clientWidth < 600 ? 52 : 64));
    box.classList.toggle("busy", t.busy);
    if (!t.plan) {
      return box.replaceChildren(make("header", {}, make("h1", { textContent: "Überblick" }), make("p", { textContent: t.busy || !t.forecast ? "Route wird berechnet …" : t.error ? `${t.error}.` : "Hier steht alles für den Törn, sobald Start und Ziel feststehen." }), button("Törn planen", host.edit, { className: "main" })), host.levels.box, host.pages);
    }
    const p = t.plan;
    const r = along(t.invented ? {} : (t.forecast?.reports ?? {}), p.samples.map((s) => s.pos));
    box.replaceChildren(
      ...(t.invented ? [make("p", { className: "banner", textContent: t.past ? `Wetter vom ${t.past}, ohne Strom. Keine Vorhersage` : "Erfundenes Wetter, nur zum Üben" })] : []),
      headline(t, p, r.warnings.length),
      figures(p, t),
      make("div", { className: "cards-grid" }, chart(t, p), scaleCard(rated(t)), report(t, r), host.levels.box, host.pages, todo(t), light(p), harbours(t, p), ...(expert() ? [sources()] : []), table(t)),
      make("p", { className: "hint foot", textContent: `Nicht zur Navigation. Gerechnet aus Vorhersage und Modell der Obrigado, Stand ${onDay(Date.now() / 1000)}.` }),
    );
  }
  new ResizeObserver(() => {
    if (shown && Math.abs(width - Math.floor(box.clientWidth - (box.clientWidth < 600 ? 52 : 64))) > 4) draw();
  }).observe(box);
  return {
    draw,
    toggle(on: boolean) {
      shown = on;
      draw();
    },
  };
}

/** Eigene Orte: benannte Wegpunkte, abgeglichen wie die Routen. Und das Menü an einer Stelle der Karte */
import { Popup, type Marker } from "maplibre-gl";
import { attempt, button, make, toast } from "./dom.ts";
import { HARBOURS, nameOf } from "./harbours.ts";
import { marker, spot, type Sheet } from "./map.ts";
import { newId, type Place, type Store } from "./sync.ts";
import { miles } from "./trip.ts";
import type { Pos } from "./types.ts";

let list: Place[] = [];
export const places = () => list;
const near = (a: Pos, b: Pos) => Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6;
/** Eigener Name vor dem eingebauten */
export const nameAt = (p: Pos): string | undefined => list.find((o) => near(o, p))?.name ?? nameOf(p);

/** Name des nächsten Hafens oder Orts in dieser Entfernung, sm */
export function nameNear(p: Pos, reach = 1.5): string | undefined {
  const all = [...list, ...HARBOURS.flatMap(([, l]) => l).map(([name, lat, lon]) => ({ name, lat, lon }))];
  const near = all.map((o) => ({ o, d: miles(o, p) })).filter(({ d }) => d < reach);
  return near.sort((a, b) => a.d - b.d)[0]?.o.name;
}

/** Blase an einer Stelle; es gibt immer nur eine */
let bubble: Popup | null = null;
let closed = () => {};
export const isOpen = () => bubble !== null;
let opened = 0;
export function shut() {
  bubble?.remove();
  bubble = null;
}
export function show(sheet: Sheet, p: Pos, content: HTMLElement, after = () => {}) {
  shut();
  closed = after;
  const mine = new Popup({ closeOnClick: false, maxWidth: "300px", offset: 14, focusAfterOpen: false }).setLngLat(spot(p)).setDOMContent(content).addTo(sheet.map);
  mine.on("close", () => {
    if (bubble === mine) bubble = null;
    if (closed === after) closed();
  });
  bubble = mine;
  opened = performance.now();
}

export interface Hooks {
  sheet: Sheet;
  shelf: () => Store;
  /** Sind Orte gerade zu sehen? */
  active: () => boolean;
  /** Darf ein Druck auf die Karte das Menü öffnen? */
  open: () => boolean;
  /** Was sich mit einer Stelle machen lässt */
  uses: (p: Pos, name?: string) => [string, () => void][];
  /** Namen haben sich geändert */
  changed: () => void;
  text: (p: Pos) => string;
}

export function startPlaces({ sheet, shelf, active, open, uses, changed, text }: Hooks, box: HTMLElement) {
  const { map } = sheet;
  let marks: Marker[] = [];

  async function save(p: Place, done: string) {
    if (!(await attempt(shelf().putPlace(p), done))) return;
    list = [...list.filter((o) => o.id !== p.id), p].sort((a, b) => a.name.localeCompare(b.name, "de"));
    draw();
  }
  async function drop(p: Place) {
    if (!(await attempt(shelf().dropPlace(p.id)))) return;
    list = list.filter((o) => o.id !== p.id);
    draw();
    toast(`„${p.name}“ gelöscht`, "Rückgängig", () => void save(p, ""));
  }

  /** Name eingeben und merken; an einem bekannten Ort: umbenennen */
  function form(p: Pos, known?: Place, name = "") {
    const input = make("input", { type: "text", value: known?.name ?? name, placeholder: "z. B. Ankerbucht", ariaLabel: "Name des Orts", maxLength: 60, required: true });
    const f = make("form", { className: "row" }, input, make("button", { type: "submit", className: "main", textContent: "Merken" }));
    f.onsubmit = (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      shut();
      void save({ id: known?.id ?? newId(), name: text, lat: p.lat, lon: p.lon }, `„${text}“ gemerkt`);
    };
    return { f, input };
  }
  /** Knopf, der sich in das Namensfeld verwandelt */
  function remember(p: Pos, name = "") {
    const b = button("Ort merken", () => {
      const { f, input } = form(p, undefined, name);
      b.replaceWith(f);
      input.focus();
    });
    return b;
  }

  function menu(p: Pos, known?: Place) {
    const act = uses(p, known?.name).map(([name, run]) => button(name, () => (shut(), run())));
    const rename = known && button("Umbenennen", () => {
      const { f, input } = form(known, known);
      rename!.replaceWith(f);
      input.select();
    });
    show(sheet, p, make("div", { className: "menu" }, make("b", { textContent: known?.name ?? "Diese Stelle" }), make("small", { textContent: text(p) }), ...act, ...(known ? [rename!, button("Ort löschen", () => (shut(), void drop(known)))] : [remember(p)])));
  }

  function draw() {
    marks.forEach((m) => m.remove());
    marks = active() ? list.map((p) => {
      const m = marker(`<button type="button" class="place"><i></i></button>`, { anchor: "left", offset: [-7, 0] }).setLngLat(spot(p)).addTo(map);
      const b = m.getElement().querySelector("button")!;
      b.append(p.name);
      b.onclick = (e) => {
        e.stopPropagation();
        if (open()) menu(p, p);
      };
      return m;
    }) : [];
    box.replaceChildren(
      ...(list.length ? [] : [make("p", { className: "hint", textContent: "Noch keine. Auf der Karte lange drücken und „Ort merken“ wählen." })]),
      ...list.map((p) => make("li", {}, button(p.name, () => (map.easeTo({ center: spot(p) }), menu(p, p))), button("✕", () => void drop(p), { ariaLabel: `${p.name} löschen` }))),
    );
    changed();
  }

  // Lange drücken oder Rechtsklick
  let wait = 0;
  let from = { x: 0, y: 0 };
  let swallow = false;
  let finger = false;
  const lift = () => clearTimeout(wait);
  const here = (l: { lat: number; lng: number }) => menu({ lat: l.lat, lon: l.lng });
  map.on("contextmenu", (e) => {
    lift();
    // Android meldet langes Drücken auch so, und beim Loslassen kommt noch ein Klick
    swallow = finger;
    if (open()) here(e.lngLat);
  });
  map.on("touchstart", (e) => {
    lift();
    [swallow, finger] = [false, true];
    if (e.points.length > 1 || !open()) return;
    from = e.point;
    wait = window.setTimeout(() => {
      swallow = true;
      navigator.vibrate?.(15);
      here(e.lngLat);
    }, 550);
  });
  map.on("touchmove", (e) => Math.hypot(e.point.x - from.x, e.point.y - from.y) > 8 && lift());
  for (const end of ["touchend", "touchcancel"] as const) map.on(end, () => (lift(), (finger = false)));
  // Auf das Antippen, das die Blase geöffnet hat, folgt noch ein Klick
  map.on("click", () => (swallow ? (swallow = false) : performance.now() - opened > 400 && shut()));

  return {
    draw,
    remember,
    async refresh() {
      await attempt(shelf().places().then((l) => (list = l)));
      draw();
    },
  };
}

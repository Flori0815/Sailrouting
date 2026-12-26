/** „Meine Routen“: wiederfinden über Karte, Monat und Suche */
import { $, attempt, button, make, toast } from "./dom.ts";
import { line, type Feature, type Sheet } from "./map.ts";
import { number } from "./plan.ts";
import { matches, monthOf, newest } from "./routes.ts";
import type { SavedRoute, Store } from "./sync.ts";
import type { Pos } from "./types.ts";

export interface Hooks {
  sheet: Sheet;
  shelf: () => Store;
  /** Ist die Übersicht zu sehen? */
  shown: () => boolean;
  open: (r: SavedRoute, back: boolean) => void;
  name: (p: Pos) => string;
  /** Die Liste ist neu */
  changed: () => void;
}
const day = new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "numeric" });
/** Ab so vielen Routen lohnt sich ein Suchfeld */
const MANY = 6;

export function startLibrary({ sheet, shelf, shown, open, name, changed }: Hooks) {
  let list: SavedRoute[] = [];
  let picked = "";
  const search = $<HTMLInputElement>("find");
  const track = (r: SavedRoute) => r.course?.points ?? r.shape ?? r.points;
  const ends = (r: SavedRoute) => (r.points.length ? [r.points[0], r.points.at(-1)!].map(name) : []);
  const visible = () => list.filter((r) => matches(r, search.value, ends(r)));

  function facts(r: SavedRoute) {
    const way = ends(r).join(" – ");
    const when = r.used ? `${r.trips && r.trips > 1 ? `${r.trips}-mal gefahren, zuletzt` : "gefahren"} ${day.format(r.used * 1000)}` : r.saved ? `gespeichert ${day.format(r.saved * 1000)}` : "";
    return [way.toLowerCase() === r.name.toLowerCase() ? "" : way, r.distance ? `${number(r.distance)} sm` : "", when].filter(Boolean).join(" · ");
  }
  async function put(r: SavedRoute, done = "") {
    if (!(await attempt(shelf().putRoute(r), done))) return false;
    list = newest([...list.filter((o) => o.id !== r.id), r]);
    draw();
    return true;
  }
  async function drop(r: SavedRoute) {
    if (!(await attempt(shelf().dropRoute(r.id)))) return;
    list = list.filter((o) => o.id !== r.id);
    draw();
    toast(`„${r.name}“ gelöscht`, "Rückgängig", () => void put(r));
  }
  function pick(id: string, scroll = false) {
    picked = picked === id ? "" : id;
    draw();
    const r = list.find((o) => o.id === picked);
    if (!r) return;
    sheet.fit(track(r));
    if (scroll) $("saved").querySelector(".picked")?.scrollIntoView({ block: "nearest" });
  }

  function row(r: SavedRoute) {
    const head = button("", () => pick(r.id), { ariaExpanded: String(r.id === picked), className: "route" });
    head.append(make("b", { textContent: r.name }), make("small", { textContent: facts(r) }));
    if (r.id !== picked) return make("li", {}, head);
    const rename = button("Umbenennen", () => {
      const input = make("input", { type: "text", value: r.name, ariaLabel: "Name der Route", maxLength: 80, required: true });
      const form = make("form", { className: "row" }, input, make("button", { type: "submit", className: "main", textContent: "Fertig" }));
      form.onsubmit = (e) => {
        e.preventDefault();
        if (input.value.trim()) void put({ ...r, name: input.value.trim() });
      };
      acts.replaceWith(form);
      input.select();
    });
    const acts = make("div", { className: "acts" }, button("Öffnen", () => open(r, false), { className: "main" }), button("Rückweg", () => open(r, true)), rename, button("Löschen", () => void drop(r)));
    return make("li", { className: "picked" }, head, acts);
  }
  function draw() {
    $("find").hidden = list.length < MANY && !search.value;
    const found = visible();
    const rows: HTMLElement[] = [];
    let month = "";
    for (const r of found) {
      if (monthOf(r) !== month) rows.push(make("li", { className: "day", textContent: (month = monthOf(r)) }));
      rows.push(row(r));
    }
    if (!list.length) rows.push(make("li", { className: "hint", textContent: "Noch keine. „Speichern“ legt eine Route hier ab, und an Bord kommt jede gefahrene von selbst dazu." }));
    else if (!found.length) rows.push(make("li", { className: "hint", textContent: "Nichts gefunden." }));
    $("saved").replaceChildren(...rows);
    drawMap();
    changed();
  }
  function drawMap() {
    // Die gewählte zuletzt, dann liegt sie oben
    const features: Feature[] = shown() ? visible().sort((a, b) => Number(a.id === picked) - Number(b.id === picked)).map((r) => line(track(r), { id: r.id, kind: r.id === picked ? "picked" : "other" })) : [];
    sheet.set("library", features);
  }
  search.oninput = () => {
    picked = "";
    draw();
    fit();
  };
  const fit = () => sheet.fit(visible().flatMap(track));

  sheet.map.on("click", ({ point: { x, y } }) => {
    if (!shown()) return;
    const near = sheet.map.queryRenderedFeatures([[x - 14, y - 14], [x + 14, y + 14]], { layers: ["library"] });
    // Liegen mehrere übereinander, kommt mit jedem Tipp die nächste
    const ids = [...new Set(near.map((f) => String(f.properties.id)))].sort();
    if (ids.length) pick(ids[(ids.indexOf(picked) + 1) % ids.length] === picked ? "" : ids[(ids.indexOf(picked) + 1) % ids.length], true);
  });

  return {
    drawMap,
    draw,
    put,
    fit,
    all: () => list,
    async refresh() {
      await attempt(shelf().routes().then((r) => (list = newest(r))));
      draw();
    },
  };
}

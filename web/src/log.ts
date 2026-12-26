/** Logbuch: schnell eintragen, nachlesen, berichtigen */
import { $, attempt, button, make } from "./dom.ts";
import { line, type Sheet } from "./map.ts";
import { at, bearing, number } from "./plan.ts";
import type { Entry, Store, Template } from "./sync.ts";

const title = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function startLog(store: () => Store, sheet: Sheet, active: () => boolean) {
  let days: string[] = [];
  let shown = 3;

  function facts(e: Entry) {
    const n = e.nav;
    if (!n) return "";
    const list = [
      `${number(n.lat, 3)}° N ${number(n.lon, 3)}° O`,
      n.sog !== undefined ? `${number(n.sog, 1)} kn${n.cog !== undefined ? ` ${bearing(n.cog)}` : ""}` : "",
      n.tws !== undefined ? `Wind ${n.twd !== undefined ? `${bearing(n.twd)} ` : ""}${number(n.tws)} kn` : "",
      n.depth !== undefined ? `Tiefe ${number(n.depth, 1)} m` : "",
    ];
    return list.filter(Boolean).join(" · ");
  }

  function row(e: Entry) {
    const li = make("li", {}, make("time", { textContent: at(Date.parse(e.ts) / 1000) }), make("div", {}, e.text, ...(facts(e) ? [make("small", { textContent: facts(e) })] : [])));
    const edit = button("Ändern", () => {
      const text = make("textarea", { value: e.text, rows: 3, ariaLabel: "Text des Eintrags" });
      const act = async (t: string | null) => (await attempt(store().change(e, t))) && void draw();
      li.replaceChildren(make("div", { className: "edit" }, text, make("div", { className: "row" }, button("Speichern", () => void act(text.value.trim() || null), { className: "main" }), button("Löschen", () => void act(null)), button("Abbrechen", () => li.replaceWith(row(e))))));
      text.focus();
    });
    li.append(edit);
    return li;
  }

  async function draw() {
    if (!active()) return;
    const s = store();
    $("log-off").hidden = s.hasLog;
    $("log-on").hidden = !s.hasLog;
    if (!s.hasLog) return;
    await attempt(
      (async () => {
        days = await s.days();
        const lists = await Promise.all(days.slice(0, shown).map(async (d) => [d, await s.day(d)] as const));
        $("log-days").replaceChildren(
          ...lists.map(([d, list]) =>
            make("section", {}, make("h3", {}, title.format(new Date(`${d}T12:00:00Z`)), button("Track", () => void showTrack(d))), make("ol", { className: "log" }, ...[...list].reverse().map(row))),
          ),
          ...(days.length > shown ? [button("Ältere Tage", () => ((shown += 7), void draw()))] : []),
          ...(days.length ? [] : [make("p", { className: "hint", textContent: "Noch kein Eintrag." })]),
        );
      })(),
    );
  }

  async function showTrack(day: string) {
    await attempt(
      (async () => {
        const points = await store().track(day);
        if (points.length < 2) throw new Error("Für diesen Tag gibt es keinen Track");
        sheet.set("past", [line(points)]);
        sheet.fit(points);
      })(),
    );
  }

  async function add(type: string, text: string, t?: Template, fields?: Record<string, string>) {
    if (await attempt(store().add({ type, text, ...(t ? { template_id: t.id, fields } : {}) }), "Eingetragen")) void draw();
  }

  /** Fragen einer Vorlage nacheinander, mit großen Knöpfen */
  function ask(t: Template) {
    const box = $("log-ask");
    const values: Record<string, string> = {};
    const close = () => ((box.hidden = true), ($("log-pick").hidden = false));
    const step = (i: number) => {
      const q = t.ask?.[i];
      if (!q) {
        close();
        return void add(t.type, t.text.replace(/\{(\w+)\}/g, (_, k) => values[k] ?? ""), t, values);
      }
      const next = (v: string) => {
        const prefix = (q as { prefix?: string }).prefix ?? "";
        values[q.key] = v && prefix + v;
        step(i + 1);
      };
      const head = make("h3", { textContent: `${t.label}: ${q.label}` });
      const back = button("Abbrechen", close);
      if (q.choices) return box.replaceChildren(head, make("div", { className: "choices" }, ...q.choices.map((c) => button(c, () => next(c)))), back);
      const input = make("input", { type: "text", inputMode: q.number ? "decimal" : "text", ariaLabel: q.label });
      input.onkeydown = (e: KeyboardEvent) => e.key === "Enter" && next(input.value.trim());
      box.replaceChildren(head, input, make("div", { className: "row" }, button("Weiter", () => next(input.value.trim()), { className: "main" }), back));
      input.focus();
    };
    box.hidden = false;
    $("log-pick").hidden = true;
    step(0);
  }

  async function drawTemplates() {
    const { groups } = await store().templates();
    $("log-pick").replaceChildren(...groups.flatMap((g) => [make("h3", { textContent: g.name }), make("div", { className: "choices" }, ...g.items.map((t) => button(t.label, () => (t.ask?.length ? ask(t) : void add(t.type, t.text, t)))))]));
  }

  const free = $<HTMLInputElement>("log-text");
  const send = () => {
    const text = free.value.trim();
    if (!text) return;
    free.value = "";
    void add("ereignis", text);
  };
  $("log-add").onclick = send;
  free.onkeydown = (e) => e.key === "Enter" && send();

  return {
    refresh() {
      if (!active()) return;
      if (store().hasLog) void attempt(drawTemplates());
      void draw();
    },
  };
}

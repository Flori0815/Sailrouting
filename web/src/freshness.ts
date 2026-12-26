/** Leiste oben und Blatt „Woher kommt das?“: Herkunft, Weg und Alter aller Daten */
import { $, button, make } from "./dom.ts";
import { ago, digest, origins, STATES, type Known, type Origin } from "./origins.ts";
import { onDay } from "./plan.ts";

const mark = (o: Pick<Origin, "state">) => make("i", { className: `dot ${o.state}`, ariaHidden: "true" });
export const aged = (o: Origin) => (o.age === null ? (o.state === "good" ? "vorhanden" : o.id === "sync" ? "aus" : STATES[o.state]) : o.age < 5 ? "gerade eben" : `${ago(o.age)} alt`);

export function row(o: Origin) {
  const facts = [o.age === null ? "" : `${o.since} ${o.age < 90 ? `vor ${ago(o.age)}`.replace("vor jetzt", "gerade eben") : onDay(Date.now() / 1000 - o.age)}`, o.until ? `gilt bis ${onDay(o.until)}` : ""].filter(Boolean).join(", ");
  return make(
    "details",
    { className: "origin" },
    make("summary", {}, mark(o), make("b", { textContent: o.name }), make("span", { textContent: aged(o) })),
    make("ol", { className: "path" }, ...o.path.map((p) => make("li", { textContent: p }))),
    make("dl", {}, ...([["Von wem", o.maker], ["Gerade", o.now], ["Stand", facts], ["Gut zu wissen", o.note]] as const).filter(([, v]) => v).flatMap(([k, v]) => [make("dt", { textContent: k }), make("dd", { textContent: v })])),
  );
}

export function startFreshness(known: () => Known) {
  const sheet = $<HTMLDialogElement>("sheet");
  let open: string | null = null;
  const list = () => origins(known());

  function bar() {
    const k = known();
    $("origins").replaceChildren(...digest(origins(k), k.system !== null).map((d) => make("span", { className: d.state }, mark(d), make("small", { textContent: d.name }), d.text)));
  }

  /** Blatt öffnen, auf Wunsch gleich bei einer Angabe */
  function show(id?: string) {
    const all = list();
    open = id ?? null;
    const groups = [...new Set(all.map((o) => o.group))].sort((a, b) => Number(b === all.find((o) => o.id === id)?.group) - Number(a === all.find((o) => o.id === id)?.group));
    sheet.replaceChildren(
      make("header", {}, make("h2", { id: "sheet-title", textContent: "Woher kommt das?" }), button("Schließen", () => sheet.close())),
      make("p", { className: "key" }, ...(["good", "old", "bad", "off"] as const).flatMap((s) => [mark({ state: s }), `${STATES[s]} `])),
      ...groups.map((g) => make("section", {}, make("h3", { textContent: g }), ...all.filter((o) => o.group === g).map((o) => Object.assign(row(o), { open: o.id === id })))),
    );
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
    if (open) sheet.querySelector("details[open]")?.scrollIntoView({ block: "nearest" });
  }
  // Tipp neben das Blatt schließt es
  sheet.onclick = (e) => void (e.target === sheet && sheet.close());
  $("origins").onclick = () => show();
  bar();
  setInterval(bar, 5000);
  return { bar, show, list };
}

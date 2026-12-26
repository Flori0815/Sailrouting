/** Programm an Bord: nach einer neuen Fassung sehen, sie einspielen, und was die installierten gebracht haben */
import { attempt, button, make, renew } from "./dom.ts";
import { onDay } from "./plan.ts";
import { api } from "./sync.ts";

interface State {
  version: string;
  installed: { version: string; time: number; changes: string[]; back: boolean }[];
  checked: number;
  latest: { version: string; changes: string[] } | null;
  /** Der Updatedienst nimmt Wünsche an */
  ready: boolean;
  waiting: boolean;
  silent: boolean;
  report: { time: number; text: string; running: boolean; failed: boolean } | null;
}
const list = (changes: string[]) => make("ul", { className: "changes" }, ...changes.map((c) => make("li", { textContent: c })));

/** Der Inhalt erneuert sich von selbst, solange er zu sehen ist */
export function programPart() {
  const box = make("div", { id: "program" });
  let searching = false;
  let asked = false;
  let sending = false;

  async function draw() {
    const s = await api<State>("update").catch(() => null);
    // Beim Einspielen startet der Server neu, danach lädt die Seite von selbst
    if (!s) return renew(box, make("p", { textContent: asked ? "Der Plotter startet neu …" : "Keine Verbindung zum Bordserver" }));
    const [r, fresh] = [s.report, s.latest && s.latest.version !== s.version ? s.latest : null];
    const busy = sending || (s.waiting && !s.silent) || !!r?.running;
    asked &&= busy || sending;
    const act = (path: string) => async () => {
      if (path === "check") searching = true;
      else asked = true;
      sending = true;
      void draw();
      const good = await attempt(api(`update/${path}`, "POST"));
      searching = sending = false;
      if (!good) asked = false;
      void draw();
    };
    renew(
      box,
      make("p", {}, "Installiert: ", make("b", { textContent: s.version })),
      ...(s.latest && !fresh ? [make("p", { textContent: `Das ist die neueste Fassung, geprüft ${onDay(s.checked)}.` })] : []),
      ...(fresh ? [make("p", {}, "Neu: ", make("b", { textContent: fresh.version })), list(fresh.changes)] : []),
      make(
        "div",
        { className: "row" },
        button(searching ? "Sucht …" : "Nach Updates suchen", () => void act("check")(), { disabled: searching || busy }),
        ...(fresh && s.ready ? [button("Herunterladen und einspielen", () => void act("install")(), { className: "main", disabled: busy })] : []),
      ),
      ...(s.silent
        ? [make("p", { className: "error", textContent: "Der Updatedienst antwortet nicht. Er versucht es von selbst wieder, spätestens in 30 min." })]
        : s.waiting
          ? [make("p", { textContent: "Der Updatedienst startet …" })]
          : r && (r.running || r.text !== "Eingerichtet")
            ? [make("p", { className: r.failed ? "error" : "", textContent: r.running ? `${r.text} …` : `Letzter Lauf ${onDay(r.time)}: ${r.text}.` })]
            : []),
      ...(fresh && !s.ready ? [make("p", { textContent: "Einspielen auf Knopfdruck geht nach dem nächsten Suchlauf des Pi. Bis dahin kommt die Fassung von selbst." })] : []),
      make("p", { className: "hint", textContent: "Sucht auch von selbst alle 30 min. Während der Fahrt, vor Anker und mit aktiver Route wird nur geladen, nicht eingespielt. Beim Einspielen startet der Plotter neu." }),
      make("h3", { textContent: "Installierte Fassungen" }),
      ...(s.installed.length ? [] : [make("p", { textContent: "Entwicklungsfassung, noch nichts installiert." })]),
      ...s.installed.flatMap((v) => [
        make("p", { className: "version" }, make("b", { textContent: v.version }), ` seit ${onDay(v.time)}`),
        list(v.back ? ["Zurück auf diese ältere Fassung"] : v.changes.length ? v.changes : ["Keine Angaben"]),
      ]),
    );
  }
  void draw();
  setInterval(() => box.closest("details")?.open && box.offsetParent && void draw(), 1500);
  return box;
}

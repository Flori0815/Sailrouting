/** „Planen lassen“: Frage stellen, Fortschritt sehen, Vorschläge übernehmen */
import { $, attempt, button, make, toast } from "./dom.ts";
import type { startHelper } from "./helper.ts";
import { answer, connect, converse, letter, PROVIDERS, type Bench, type Proposal, type Voice } from "./pilot.ts";
import { duration, number } from "./plan.ts";
import { along } from "./report.ts";
import { judge, span, VERDICTS } from "./trip.ts";
import type { Plan } from "./types.ts";

const IDEAS = ["Wann ist die beste Zeit für diesen Törn?", "Tagestörn morgen, höchstens 6 Stunden", "Ruhiges Wochenende, wenig Kreuzen"];

export function startAsk(bench: Omit<Bench, "propose">, helper: ReturnType<typeof startHelper>, take: (p: Proposal) => void) {
  const box = $("ask");
  const wish = make("textarea", { rows: 3, placeholder: "Was habt ihr vor? Zum Beispiel: Samstag nach Marstal, Sonntag zurück, nicht über 5 Windstärken", ariaLabel: "Wunsch für den Törn" });
  const go = button("Planen lassen", () => void start(), { className: "main" });
  const steps = make("ol", { className: "steps", ariaLive: "polite" });
  const text = make("p", { className: "said" });
  const cards = make("div", { className: "cards" });
  const extra = make("div");
  let voice: Voice | null = null;
  let who = "";
  let stop: AbortController | null = null;

  async function show(p: Proposal) {
    const card = make("article", { className: "proposal" }, make("h3", { textContent: p.title }));
    let plan: Plan | null = null;
    let why = "";
    // Die Zahlen auf der Karte rechnet der Router, nicht das Modell
    await bench.plan(p.points, p.departure, false).then((r) => (plan = r), (e: Error) => (why = e.message));
    card.append(make("p", { textContent: p.points.map((q) => q.name).join(" → ") }));
    if (plan) {
      const r = plan as Plan;
      const t = bench.trip();
      const { level, reasons } = judge({ ...t, points: p.points, plan: r }, bench.now(), t.invented ? 0 : along(t.forecast?.reports ?? {}, r.samples.map((s) => s.pos)).warnings.length);
      card.append(
        make("p", {}, make("b", { textContent: span(r) }), make("br"), `${duration(r.arrival - r.departure)}, ${number(r.distance, 1)} sm, Wind bis ${number(r.maxWind)} kn, Böen ${number(r.maxGust)} kn, Wellen bis ${number(r.maxHs, 1)} m`),
        make("div", { className: `verdict ${level}` }, make("b", { textContent: VERDICTS[level] }), ...reasons.slice(0, 2).map((t) => make("span", { textContent: t }))),
      );
    } else card.append(make("p", { className: "error", textContent: `Der Router findet dafür keine Route: ${why}.` }));
    const list = (title: string, items: string[]) => (items.length ? [make("h4", { textContent: title }), make("ul", {}, ...items.map((t) => make("li", { textContent: t })))] : []);
    card.append(...list("Warum", p.why), ...list("Darauf achten", p.risks));
    if (plan) card.append(button("Übernehmen", () => (take(p), toast("Übernommen, der Router rechnet")), { className: "main" }));
    cards.append(card);
    if (!plan) throw new Error(`Der Router findet keine Route: ${why}`);
  }

  function step(t: string) {
    steps.querySelector(".now")?.classList.remove("now");
    steps.append(make("li", { className: "now", textContent: t }));
  }

  async function start() {
    if (stop) return stop.abort();
    const line = await helper.line().catch(() => null);
    if (!line) return setup();
    const name = PROVIDERS[line.provider].name;
    const id = JSON.stringify([line.provider, line.model]);
    if (who !== id) [voice, who] = [null, id];
    const question = wish.value.trim() || IDEAS[0];
    wish.value = question;
    stop = new AbortController();
    const { signal } = stop;
    go.textContent = "Abbrechen";
    extra.replaceChildren();
    for (const e of [steps, text, cards]) e.replaceChildren();
    step(`${name} liest eure Frage`);
    const { invented } = bench.trip();
    try {
      voice ??= await connect(line);
      text.textContent = await converse(voice, question, { ...bench, propose: show }, step, signal);
      steps.replaceChildren(make("li", { className: "done", textContent: `Von ${name}${invented ? ", mit erfundenem Wetter" : ""}. Kann sich irren, die Zahlen auf den Karten rechnet der Router.` }));
      wish.value = "";
      wish.placeholder = "Nachfragen oder etwas ändern …";
    } catch (e) {
      // Ein abgebrochenes Gespräch lässt sich nicht fortsetzen
      voice = null;
      step(signal.aborted ? "Abgebrochen" : (e as Error).message);
    }
    steps.querySelector(".now")?.classList.remove("now");
    stop = null;
    go.textContent = "Planen lassen";
  }

  function setup() {
    const paste = make("textarea", { rows: 3, placeholder: "Antwort hier einfügen", ariaLabel: "Antwort von Claude oder Gemini" });
    const copy = button("1. Auftrag kopieren", async () => {
      copy.disabled = true;
      await attempt(
        letter({ ...bench, propose: show }, wish.value.trim()).then(async (t) => {
          // Ohne https, also im Bordnetz, gibt es keine Zwischenablage: dann von Hand kopieren
          if (navigator.clipboard) return void (await navigator.clipboard.writeText(t));
          const area = make("textarea", { value: t, readOnly: true, rows: 5, ariaLabel: "Auftrag" });
          copy.after(area);
          area.select();
          if (!document.execCommand("copy")) throw new Error("Bitte den markierten Text von Hand kopieren");
        }),
        "Kopiert. Jetzt in Claude oder Gemini einfügen",
      );
      copy.disabled = false;
    });
    extra.replaceChildren(
      make("h3", { textContent: "Ohne Schlüssel, in der Claude-App" }),
      make("p", { textContent: "In der Claude-App unter Code das Repo Sailrouting öffnen und schreiben, was ihr vorhabt. Claude führt den Router dort selbst aus und schickt einen Link, der den Vorschlag hier öffnet." }),
      make("h3", { textContent: "Ohne Schlüssel, mit Kopieren" }),
      make("p", { textContent: "Der Auftrag enthält Törn, Wetter und Grenzen. In die App von Claude oder Gemini einfügen, abschicken, Antwort zurückholen." }),
      make("div", { className: "row" }, copy),
      paste,
      make("div", { className: "row" }, button("2. Vorschlag ansehen", () => void attempt((async () => (cards.replaceChildren(), await show(answer(paste.value))))()))),
      make("h3", { textContent: "Direkt verbunden" }),
      make("p", { textContent: "Dann fragt die Hilfe Wetter und Routen selbst ab und rechnet mehrere Abfahrten durch." }),
      helper.form(() => void draw()),
    );
  }

  async function draw() {
    const line = await helper.line().catch(() => null);
    $("ask-with").textContent = line ? `Mit ${PROVIDERS[line.provider].name}` : "Mit Claude oder Gemini";
    if (line) extra.replaceChildren();
  }

  box.append(
    make("h2", { id: "h-ask" }, "Oder planen lassen ", make("small", { id: "ask-with" })),
    wish,
    make("div", { className: "chips" }, ...IDEAS.map((t) => button(t, () => ((wish.value = t), wish.focus())))),
    make("div", { className: "row" }, go, button("Einrichten", setup)),
    steps,
    text,
    cards,
    extra,
  );
  void draw();
  /** Vorschlag aus einem Link */
  async function offer(p: Proposal) {
    cards.replaceChildren();
    await attempt(show(p));
    cards.scrollIntoView({ block: "start" });
  }
  return { refresh: draw, offer };
}

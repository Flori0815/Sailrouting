/** Ein Abschnitt der Route im SailSim: gleiche Bedingungen, gleiche Segel, das Boot in Bewegung */
import { button, make } from "./dom.ts";
import type { Leg } from "./plan.ts";
import type { Plan } from "./types.ts";

const HOME = "https://flori0815.github.io/SailSim/";
/** Mitgelieferte Fassung an Bord, läuft ohne Internet */
const ON_BOARD = "sailsim/";

/**
 * Der Link trägt alle Abschnitte, damit man dort weiterblättern kann. Der Kanal fehlt, dort wird nicht gesegelt. Reihenfolge der Werte wie `Leg` in
 * SailSim `web/src/route.ts`; Abschnitte trennt `_` vor einer Ziffer, denn Segelnamen enthalten es auch. Es gilt der Teilschritt in der Mitte, nur die Böe ist die stärkste des Abschnitts
 */
export function simLink(title: string, plan: Plan, legs: Leg[], at: number): string {
  const sea = legs.filter((l) => !l.canal);
  const route = sea.map((l) => {
    const middle = (l.start + l.end) / 2;
    const s = plan.samples.findLast((s) => s.time <= middle)!;
    const n = (v: number, digits = 0) => String(Number(v.toFixed(digits)));
    return [n(l.start), n(l.end), l.sail, n(s.wind, 1), n(s.windFrom), n(l.gust, 1), n(s.twa), n(s.hs, 1), n(s.tp, 1), n(s.waveFrom), n(s.drift, 1), n(s.set), n(s.stw, 1), n(s.sog, 1), n(s.heel)].join(",");
  });
  // Der Teil hinter der Raute bleibt im Browser, kein Server bekommt die Route zu sehen
  return `${HOME}?boot=obrigado#${new URLSearchParams({ titel: title, i: String(sea.indexOf(legs[at])) })}&route=${route.join("_")}`;
}

/** An Bord läuft der Plotter ohne Adresszeile und Zurück-Knopf: dort öffnet sich der SailSim in der Seite */
export function simButton(href: string) {
  const a = make("a", { className: "sim", href, target: "_blank", rel: "noopener", textContent: "Ansehen", title: "Im SailSim ansehen" });
  a.onclick = async (e) => {
    e.stopPropagation();
    if (!document.body.classList.contains("board")) return;
    e.preventDefault();
    const local = await fetch(ON_BOARD, { method: "HEAD" }).then((r) => r.ok, () => false);
    if (document.getElementById("sim")) return;
    const src = local ? href.replace(HOME, ON_BOARD) : href;
    const box = make("dialog", { id: "sim", ariaLabel: "SailSim" }, make("header", {}, make("h2", { textContent: "SailSim" }), make("small", { textContent: local ? "" : "Kommt aus dem Internet" }), button("Schließen", () => box.close())), make("iframe", { src, title: "SailSim" }));
    box.onclose = () => box.remove();
    document.body.append(box);
    box.showModal();
  };
  return a;
}

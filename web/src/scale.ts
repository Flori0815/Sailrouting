/** Die Skala zeigen: kurz im Planer, mit Erklärung im Überblick */
import { make } from "./dom.ts";
import { at, duration, number } from "./plan.ts";
import { deepest, DRAFT, LITTLE, metres, NO_WATER, origin, SCALE, shallow, STEPS, type Rated, type Rating } from "./rating.ts";

/** Fünf Felder, gefüllt bis zur Stufe */
const ladder = (level: number) => make("span", { className: `ladder l${level}`, ariaHidden: "true" }, ...SCALE.map((_, i) => make("i", { className: i <= level ? "on" : "" })));
/** Stufe eines Abschnitts als Marke */
export const chip = (r: Rated) => make("span", { className: `chip l${r.level}`, title: r.why, textContent: SCALE[r.level].name });
export const depth = (r: Rated) => make("span", { className: shallow(r.water), title: r.water ? origin(r.water) : "", textContent: metres(r.water) });

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Für die erste Ebene: Stufe, warum, flachste Stelle */
export function scale(r: Rating) {
  return make(
    "div",
    { className: `scale l${r.level}` },
    make("p", {}, make("strong", { textContent: SCALE[r.level].name }), ladder(r.level)),
    make("span", { textContent: `${capital(r.why)}${r.level ? `, um ${at(r.time)}` : ""}.` }),
    ...(r.peak ? [make("span", { textContent: `Kurz ${SCALE[r.peak.level].name} um ${at(r.peak.time)}: ${r.peak.why}.` })] : []),
    make("span", { className: shallow(r.water), textContent: `${deepest(r.water)}.` }),
  );
}

/** Karte im Überblick */
export function scaleCard(r: Rating) {
  const total = r.spent.reduce((a, b) => a + b, 0);
  const row = (i: number) =>
    make(
      "li",
      { className: r.spent[i] >= 60 ? "" : "none" },
      make("span", { className: `chip l${i}`, textContent: SCALE[i].name }),
      make("span", { textContent: SCALE[i].text }),
      make("b", { textContent: r.spent[i] >= 60 ? duration(r.spent[i]) : "–" }),
    );
  const w = r.water;
  const up = (l: number[], unit: string) => `${l.map((v) => number(v, v % 1 ? 1 : 0)).join(", ")}${unit}`;
  return make(
    "section",
    { className: "card scale-card" },
    make("h2", { textContent: "Wie wird die Fahrt?" }),
    make("div", { className: "spent", ariaHidden: "true" }, ...r.spent.map((s, i) => make("i", { className: `l${i}`, style: `flex-grow:${total ? s / total : 0}`, hidden: s < 60 }))),
    make("ul", { className: "steps" }, ...SCALE.map((_, i) => row(i))),
    ...(w ? [make("p", { className: "hint", textContent: `Flachste Stelle: ${origin(w)}, Tiefgang ${number(DRAFT, 1)} m. Die Karte nennt Tiefenbereiche, gerechnet wird mit dem flachen Ende. Meist ist es dort tiefer, nachsehen könnt ihr es in der Seekarte.` })] : []),
    make(
      "details",
      { className: "full" },
      make("summary", { textContent: "So entsteht die Skala" }),
      make("p", { textContent: "Jeder Abschnitt ist so hart wie seine härteste Stelle, die Route so hart wie das, was zusammen mindestens 15 min dauert. Kürzere Spitzen stehen extra da, No-Go zählt immer. Es zählt das Größte aus Schaukeln, Lage und scheinbarem Wind." }),
      make("p", { textContent: `Schaukeln: SailSim hat die Obrigado durch Wellen verschiedener Höhe, Länge und Richtung gefahren. Grenzen im Cockpit: ${up(STEPS.heave.map((v) => v / 9.81).map((v) => Math.round(v * 100)), " % der Erdbeschleunigung")}, Rollen ${up(STEPS.roll, "°")}. Sie stammen aus Nordforsk 1987 (Passagiere, Kopfarbeit) und Tello 2011 (Arbeit auf Fischereifahrzeugen), also von größeren Schiffen.` }),
      make("p", { textContent: `Lage ${up(STEPS.heel, "°")} und scheinbarer Wind ${up(STEPS.wind, " kn")} sind Setzungen; der Wind folgt Beaufort 3, 4 und 5.` }),
      make("p", { textContent: `No-Go: Wind, Wellen oder Lage über euren Grenzen, die Linie über Land oder sicher zu wenig Wasser. Nennt die Karte einen Bereich ab 2 m und bleiben an seinem flachen Ende weniger als ${number(NO_WATER, 1)} m unter dem Kiel, steht rot „Tiefe nachsehen“. Unter ${number(LITTLE)} m steht die Tiefe orange da.` }),
      make("p", { textContent: "Brecher, Grundseen und Kreuzsee kennt die Rechnung nicht." }),
    ),
  );
}

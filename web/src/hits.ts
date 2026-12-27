/** Woher Wind, Wellen und Strom das Boot treffen, vom Bug aus. Ohne Seite prüfbar bis auf `glyph` und `cell` */
import { make } from "./dom.ts";
import type { Plan, Sample } from "./types.ts";

/** Grad vom Bug, −180 bis 180, Steuerbord positiv: von dort kommt es. Stärke im Mittel: kn oder m */
export interface Hit {
  angle: number;
  strength: number;
}
export interface Hits {
  wind: Hit | null;
  waves: Hit | null;
  current: Hit | null;
}
const RAD = Math.PI / 180;
const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

/**
 * Mittel über die Teilschritte `first` bis `last`, nach Dauer und Stärke gewichtet. Bei kurzen Schlägen wechselt der
 * Bug ständig, da zählt der Weg über Grund
 */
export function hits(plan: Plan, first: number, last: number): Hits {
  const steps = plan.samples.slice(first, last + 1);
  const mean = (from: (s: Sample) => number, size: (s: Sample) => number, least: number): Hit | null => {
    let [ahead, right, time] = [0, 0, 0];
    steps.forEach((s, i) => {
      const span = Math.max(1, (plan.samples[first + i + 1]?.time ?? plan.arrival) - s.time);
      const a = (from(s) - (s.short ? s.cog : s.heading)) * RAD;
      ahead += span * size(s) * Math.cos(a);
      right += span * size(s) * Math.sin(a);
      time += span;
    });
    const strength = Math.hypot(ahead, right) / time;
    return strength >= least ? { angle: wrap(Math.atan2(right, ahead) / RAD), strength } : null;
  };
  return {
    wind: mean((s) => s.windFrom, (s) => s.wind, 0.5),
    waves: mean((s) => s.waveFrom, (s) => s.hs, 0.05),
    current: mean((s) => s.set + 180, (s) => s.drift, 0.05),
  };
}

/** „55° Stb“, genau voraus und achteraus ohne Seite */
export function side(angle: number): string {
  const a = Math.round(Math.abs(angle));
  return a <= 5 ? "von vorn" : a >= 175 ? "von achtern" : `${a}° ${angle < 0 ? "Bb" : "Stb"}`;
}

/** Boot von oben, Bug nach oben, der Pfeil trifft es von `angle` */
function glyph(angle: number): SVGSVGElement {
  const [s, c] = [Math.sin(angle * RAD), Math.cos(angle * RAD)];
  // Spitze kurz vor der Bordwand (Ellipse 5 × 9)
  const tip = 1.5 + 1 / Math.hypot(s / 5, c / 9);
  const box = document.createElement("div");
  box.innerHTML = `<svg class="hit" viewBox="-19 -19 38 38" width="34" height="34" aria-hidden="true"><path class="hull" d="M0-9C4-4.500 5 1 3.500 8H-3.500C-5 1-4-4.500 0-9Z"/><path class="flow" transform="rotate(${angle.toFixed(0)})" d="M0-18.500V${(-tip - 3).toFixed(1)}M-3.500 ${(-tip - 5).toFixed(1)}L0 ${(-tip).toFixed(1)}L3.500 ${(-tip - 5).toFixed(1)}"/></svg>`;
  return box.firstElementChild as SVGSVGElement;
}

/** Tabellenzelle: Pfeil aufs Boot, Stärke und darunter der Winkel vom Bug */
export const cell = (hit: Hit | null, strength: string) =>
  make("td", {}, make("div", { className: "hits" }, ...(hit ? [glyph(hit.angle)] : []), make("div", {}, strength, ...(hit ? [make("small", { textContent: side(hit.angle) })] : []))));

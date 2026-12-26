/** Seewetterbericht des DWD: die Gebiete einer Route heraussuchen, im Wortlaut */
import type { Pos, Reports } from "./types.ts";

export interface Passage {
  area: string;
  when: string;
  text: string;
}
const ITEM = /^(Wind|Sicht\/Wetter|Seegang|Wetterlage|Seewetterbericht.*|\d.*):?$/;

/** Abschnitte „Gebiet: Text“; `when` ist der Tag aus „Vorhersage fuer Samstag:“ */
export function passages(text: string): Passage[] {
  const out: Passage[] = [];
  let when = "";
  let open: Passage | null = null;
  for (const line of text.split("\n").map((l) => l.trim())) {
    const day = line.match(/^Vorhersage fuer (\w+)/);
    if (day) [when, open] = [day[1], null];
    else if (/^(NR\. \d|COASTAL|Seewetterdienst)/.test(line)) open = null;
    else if (/^[A-ZÄÖÜ][^:.]*:$/.test(line) && !ITEM.test(line.slice(0, -1))) out.push((open = { area: line.slice(0, -1), when, text: "" }));
    else if (open && line) open.text += (open.text ? (/^(Wind|Sicht\/Wetter|Seegang):/.test(line) ? "\n" : " ") : "") + line;
  }
  return out.filter((p) => p.text);
}

/**
 * Gebiete an einem Ort. Die Namen sagen, wo sie liegen; die Trennlinien hier sind grob gesetzt.
 * Küste nach dem Küstenbericht, See nach dem Bericht für Nord- und Ostsee, Englisch in den Warnungen.
 */
export function areas({ lat, lon }: Pos): { coast: string; sea: string; warning: string } {
  if (lon < 9.2) {
    const helgoland = Math.abs(lat - 54.18) < 0.2 && Math.abs(lon - 7.9) < 0.4;
    return { coast: helgoland ? "Helgoland" : lat > 54.05 ? "Nordfriesische Kueste" : lon > 8.2 ? "Elbmuendung" : "Ostfriesische Kueste", sea: "Deutsche Bucht", warning: "GERMAN BIGHT" };
  }
  const sea = lat > 54.95 && lon < 13 ? "Belte und Sund" : lon < 12.5 ? "Westliche Ostsee" : "Suedliche Ostsee";
  return { coast: lon < 11.3 ? "Flensburg bis Fehmarn" : lon < 13.7 ? "Oestlich Fehmarn bis Ruegen" : "Boddengewaesser Ost und oestlich Ruegen", sea, warning: lon < 12.5 ? "WESTERN BALTIC" : "SOUTHERN BALTIC" };
}

/** Was auf dem Weg gilt: Warnungen, Küste, See */
export function along(reports: Reports, way: Pos[]): { warnings: Passage[]; coast: Passage[]; sea: Passage[] } {
  const here = way.map(areas);
  const pick = (text: string | undefined, names: string[]) => passages(text ?? "").filter((p) => names.some((n) => p.area.toLowerCase().includes(n.toLowerCase())));
  const unique = (k: "coast" | "sea" | "warning") => [...new Set(here.map((a) => a[k]))];
  return {
    warnings: pick(reports.warning?.text, [...unique("coast"), ...unique("warning")]).filter((p) => !/^no warning/i.test(p.text)),
    coast: pick(reports.coast?.text, unique("coast")),
    sea: pick(reports.sea?.text, unique("sea")),
  };
}
export const synopsis = (text: string | undefined) => text?.match(/Wetterlage[^:]*:\s*([\s\S]*?)\n\s*\n/)?.[1].replace(/\s+/g, " ").trim() ?? "";

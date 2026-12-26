/** Vorschlag als Link: Der Planer öffnet ihn als Karte zum Übernehmen. Nichts davon geht an einen Server */
import { proposal, stamp, type Proposal } from "./pilot.ts";

export function toLink(home: string, p: Proposal): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ ...p, departure: stamp(p.departure) }));
  return `${home}#toern=${btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}
/** Ein Link kann von jedem kommen, darum dieselbe Prüfung wie für Antworten eines Modells */
export function fromLink(hash: string): Proposal | null {
  const code = hash.match(/^#toern=([\w-]{10,20000})$/)?.[1];
  if (!code) return null;
  const bytes = Uint8Array.from(atob(code.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  return proposal(JSON.parse(new TextDecoder().decode(bytes)));
}

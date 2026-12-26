export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const make = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
export const button = (text: string, onclick: () => void, props: Record<string, unknown> = {}) => make("button", { type: "button", textContent: text, onclick, ...props });
export function field(name: string, note: string, input: HTMLElement) {
  return make("label", { className: "field" }, make("span", {}, name, ...(note ? [make("small", { textContent: note })] : [])), input);
}

/** Kurze Rückmeldung unten im Bild */
let hide = 0;
export function toast(text: string) {
  const box = $("toast");
  box.textContent = text;
  box.hidden = false;
  clearTimeout(hide);
  hide = window.setTimeout(() => (box.hidden = true), 4000);
}
/** Ausführen und Fehler zeigen statt verschlucken */
export async function attempt(work: Promise<unknown>, done = "") {
  try {
    await work;
    if (done) toast(done);
    return true;
  } catch (e) {
    toast((e as Error).message);
    return false;
  }
}

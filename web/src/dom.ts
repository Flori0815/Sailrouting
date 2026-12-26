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

function patch(old: ChildNode, next: ChildNode) {
  if (old.nodeName !== next.nodeName || old.childNodes.length !== next.childNodes.length) return old.replaceWith(next);
  if (!(old instanceof Element && next instanceof Element)) {
    if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
    return;
  }
  for (const { name } of [...old.attributes]) if (!next.hasAttribute(name)) old.removeAttribute(name);
  for (const { name, value } of next.attributes) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  if (old instanceof HTMLElement && next instanceof HTMLElement) old.onclick = next.onclick;
  const fresh = [...next.childNodes];
  [...old.childNodes].forEach((c, i) => patch(c, fresh[i]));
}
/**
 * Inhalt erneuern, ohne gleich gebliebene Teile auszutauschen. Was sich im Sekundentakt ändert, bliebe
 * sonst unter dem Finger nicht stehen: Ein Knopf, der beim Loslassen schon ein anderer ist, bekommt keinen Klick
 */
export function renew(box: HTMLElement, ...children: (Node | string)[]) {
  const next = make("div", {}, ...children);
  const fresh = [...next.childNodes];
  const old = [...box.childNodes];
  if (old.length !== fresh.length) box.replaceChildren(...fresh);
  else old.forEach((c, i) => patch(c, fresh[i]));
}

/** Kurze Rückmeldung unten im Bild */
let hide = 0;
export function toast(text: string, act = "", run = () => {}) {
  const box = $("toast");
  box.replaceChildren(text, ...(act ? [button(act, () => ((box.hidden = true), run()))] : []));
  box.hidden = false;
  clearTimeout(hide);
  hide = window.setTimeout(() => (box.hidden = true), act ? 8000 : 4000);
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

/**
 * Bildschirmtastatur für den Bildschirm am Pi. Die des Systems erscheint in Chromium nicht verlässlich.
 * Handys haben ihre eigene. Wer eine echte Tastatur ansteckt und tippt, sieht diese nicht mehr
 */
import { make } from "./dom.ts";

export const kiosk = globalThis.location?.hostname === "127.0.0.1";
type Field = HTMLInputElement | HTMLTextAreaElement;
const LETTERS = ["1234567890", "qwertzuiopü", "asdfghjklöä", "yxcvbnmß-."];
const SIGNS = ["1234567890", "@#/:;_+=%&", "()'\"!?°′,.", "€*<>[]~\\|-"];
const NUMBERS = ["789", "456", "123", "0,-"];
const typed = (e: Element | null): e is Field => e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && ["text", "search", "url", "password", "number", "email", "tel"].includes(e.type));

/** `lift`: Das Feld steht in einer Blase auf der Karte und muss um so viele Bildpunkte höher */
export function startKeys(lift: (by: number) => void) {
  if (!kiosk) return;
  const box = make("div", { id: "keys", role: "group", ariaLabel: "Bildschirmtastatur", hidden: true });
  let field: Field | null = null;
  let before = "";
  let big = false;
  let signs = false;
  /** Angefangene Zahl: „3,“ nimmt ein Zahlenfeld noch nicht an */
  let digits: string | null = null;
  let tapped = 0;
  let real = false;
  let settle = 0;

  const numeric = () => field instanceof HTMLInputElement && (field.type === "number" || field.inputMode === "decimal");
  function put(text: string) {
    if (!field) return;
    if (field.type === "number") {
      digits = text ? (digits ?? "") + text : (digits ?? field.value.replace(".", ",")).slice(0, -1);
      const v = digits.replace(",", ".");
      if (v === "" || /^-?\d+(\.\d+)?$/.test(v)) field.value = v;
      box.querySelector("output")!.textContent = digits || "…";
    } else {
      const [a, b] = [field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length];
      const from = text || a !== b ? a : Math.max(0, a - 1);
      if (text && field.maxLength > 0 && field.value.length - (b - a) + text.length > field.maxLength) return;
      field.setRangeText(text, from, b, "end");
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
    if (big) {
      big = false;
      draw();
    }
  }
  function close(enter: boolean) {
    const f = field;
    if (!f) return;
    field = null;
    box.hidden = true;
    // Erst nach dem Tippen, das hierher geführt hat: Sonst rutscht der Knopf unter dem Finger weg
    clearTimeout(settle);
    settle = window.setTimeout(() => document.body.classList.remove("typing"), 400);
    // Geänderte Werte meldet der Browser nur, wenn er selbst getippt hat
    if (f.value !== before) f.dispatchEvent(new Event("change", { bubbles: true }));
    if (enter && f.isConnected && !(f instanceof HTMLTextAreaElement)) {
      const go = f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      if (go && f.isConnected) f.form?.requestSubmit();
    }
    f.blur();
  }

  function key(name: string, run: () => void, props: Record<string, unknown> = {}) {
    const b = make("button", { type: "button", textContent: name, tabIndex: -1, ...props });
    let timer = 0;
    const stop = () => clearTimeout(timer);
    b.onpointerdown = (e) => {
      // Das Feld behält den Fokus
      e.preventDefault();
      run();
      if (!props.repeat) return;
      const again = () => (run(), (timer = window.setTimeout(again, 70)));
      timer = window.setTimeout(again, 450);
    };
    b.onmousedown = (e) => e.preventDefault();
    b.onpointerup = b.onpointerleave = b.onpointercancel = stop;
    return b;
  }
  function draw() {
    const number = numeric();
    box.classList.toggle("number", number);
    const erase = key("⌫", () => put(""), { ariaLabel: "Zeichen löschen", className: "wide", repeat: true });
    const done = key("Fertig", () => close(true), { className: "main wide" });
    const rows: HTMLElement[][] = (number ? NUMBERS : signs ? SIGNS : LETTERS).map((r) => [...r].map((c) => key(big && c !== "ß" ? c.toUpperCase() : c, () => put(big && c !== "ß" ? c.toUpperCase() : c))));
    if (number) {
      rows[0].push(erase);
      rows[1].push(key("Leeren", () => ((digits = ""), field && (field.value = ""), put("")), { className: "wide" }));
      rows[2].push(make("span", { className: "wide" }));
      rows[3].push(done);
    } else {
      rows[3].unshift(key("⇧", () => ((big = !big), draw()), { ariaLabel: "Großbuchstaben", className: "wide", ariaPressed: String(big) }));
      rows[3].push(erase);
      rows.push([
        key(signs ? "abc" : "#@:", () => ((signs = !signs), draw()), { className: "wide", ariaLabel: signs ? "Buchstaben" : "Zeichen" }),
        key(",", () => put(",")),
        key("Leerzeichen", () => put(" "), { className: "space" }),
        ...(field instanceof HTMLTextAreaElement ? [key("↵", () => put("\n"), { ariaLabel: "Neue Zeile" })] : []),
        done,
      ]);
    }
    box.replaceChildren(...(field?.type === "number" ? [make("output", { textContent: digits ?? (field.value.replace(".", ",") || "…") })] : []), ...rows.map((r) => make("div", {}, ...r)));
  }

  function open(f: Field) {
    if (real || f.readOnly || f.disabled) return;
    field = f;
    before = f.value;
    digits = null;
    signs = f.type === "url";
    big = f.type === "text" && !f.value && !numeric();
    // Hält die Tastatur des Systems zurück, falls sie doch einmal erscheint
    if (!numeric()) f.inputMode = "none";
    // Ein offener Dialog macht alles außerhalb unbedienbar
    (f.closest("dialog") ?? document.body).append(box);
    box.hidden = false;
    clearTimeout(settle);
    document.body.classList.add("typing");
    draw();
    if (f.type === "number") (f as HTMLInputElement).select();
    const over = f.getBoundingClientRect().bottom + 24 - box.getBoundingClientRect().top;
    if (f.closest(".maplibregl-popup")) over > 0 && lift(over);
    else f.scrollIntoView({ block: "center" });
  }

  addEventListener("pointerdown", () => (tapped = performance.now()), true);
  addEventListener("keydown", (e) => {
    if (!e.isTrusted) return;
    real = true;
    // Ein echter Tastendruck: ab jetzt wie am Rechner
    if (field) [field, box.hidden] = [null, true];
    document.body.classList.remove("typing");
  }, true);
  addEventListener("focusin", (e) => {
    const f = e.target as Element;
    // Auch Felder, die ein Knopf öffnet und gleich auswählt
    if (typed(f) && f !== field && performance.now() - tapped < 1500) open(f);
  });
  addEventListener("click", (e) => {
    if (typed(e.target as Element) && !field) open(e.target as Field);
  });
  addEventListener("focusout", (e) => e.target === field && close(false));
}

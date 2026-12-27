/** Bedienung mit dem Finger: große Auswahlblätter statt der kleinen Fenster des Browsers */
import { $, button, make, toast } from "./dom.ts";
import { kiosk } from "./keys.ts";
import { at } from "./plan.ts";

const RECENT = "sailrouting-zuletzt";
const recent = (): string[] => JSON.parse(localStorage.getItem(RECENT) ?? "[]");
const nameOfDay = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "numeric" });

function sheet(title: string, ...content: (Node | string)[]) {
  const box = make("dialog", { className: "full-sheet choose", ariaLabel: title });
  box.append(make("header", {}, make("h2", { textContent: title }), make("small"), button("Schließen", () => box.close())), make("div", { className: "sheet-page" }, ...content));
  box.onclose = () => box.remove();
  document.body.append(box);
  box.showModal();
  return box;
}
const caption = (e: HTMLElement) => e.ariaLabel ?? (e.closest("label")?.querySelector("span")?.firstChild?.textContent || e.closest("label")?.firstChild?.textContent || "Auswählen").trim();

/** Alle Einträge eines Auswahlfelds als große Knöpfe, zuletzt benutzte Orte oben, mit Suche ab zwölf */
function choose(select: HTMLSelectElement) {
  const options = [...select.options].filter((o) => o.value && !o.disabled);
  const list = make("div");
  const pick = (o: HTMLOptionElement) => {
    if (o.closest("optgroup")) localStorage.setItem(RECENT, JSON.stringify([o.text, ...recent().filter((n) => n !== o.text)].slice(0, 6)));
    box.close();
    select.value = o.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const group = (name: string, some: HTMLOptionElement[]) => (some.length ? [...(name ? [make("h3", { textContent: name })] : []), make("div", { className: "choices" }, ...some.map((o) => button(o.text, () => pick(o), { ariaPressed: String(o.selected) })))] : []);
  const find = make("input", { type: "search", placeholder: "Suchen", ariaLabel: "Suchen" });
  const draw = () => {
    const q = find.value.trim().toLowerCase();
    if (q) return list.replaceChildren(...group("", options.filter((o) => o.text.toLowerCase().includes(q))), ...(options.some((o) => o.text.toLowerCase().includes(q)) ? [] : [make("p", { textContent: "Nichts gefunden. Auf der Karte lange drücken setzt jeden anderen Ort." })]));
    const last = recent().flatMap((n) => options.find((o) => o.text === n && o.closest("optgroup")) ?? []);
    list.replaceChildren(...group("", options.filter((o) => !o.closest("optgroup"))), ...group("Zuletzt", last), ...[...select.querySelectorAll("optgroup")].flatMap((g) => group(g.label, options.filter((o) => o.closest("optgroup") === g))));
  };
  find.oninput = draw;
  draw();
  const box = sheet(caption(select), ...(options.length > 12 ? [find] : []), list);
}

/** Tag antippen, Uhrzeit in Schritten */
function clock(input: HTMLInputElement) {
  const step = 60 * 15;
  const local = (t: number) => new Date(t * 1000 - new Date(t * 1000).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  let time = new Date(input.value).getTime() / 1000;
  if (!Number.isFinite(time)) time = step * Math.ceil(Date.now() / 1000 / step);
  const day = (t: number) => local(t).slice(0, 10);
  // Rückblick auf vergangenes Wetter: Tage ab dem gewählten statt ab heute
  const back = day(time) < day(Date.now() / 1000) ? time : null;
  const big = make("strong");
  const days = make("div", { className: "choices" });
  const set = (t: number) => {
    time = step * Math.round(t / step);
    draw();
  };
  const draw = () => {
    big.textContent = at(time);
    const first = back ?? Date.now() / 1000;
    // Mittags gezählt, damit die Zeitumstellung keinen Tag verschluckt
    const noon = new Date(`${day(first)}T12:00`).getTime() / 1000;
    days.replaceChildren(...Array.from({ length: 6 }, (_, i) => noon + i * 86_400).map((t, i) => button(back === null && i < 2 ? ["Heute", "Morgen"][i] : nameOfDay.format(t * 1000), () => set(new Date(`${day(t)}T${local(time).slice(11)}`).getTime() / 1000), { ariaPressed: String(day(t) === day(time)) })));
  };
  const by = (name: string, s: number) => hold(button(name, () => {}), () => set(time + s));
  draw();
  const box = sheet(
    caption(input),
    days,
    make("div", { className: "clock" }, by("−3 h", -10_800), by("−30 min", -1800), big, by("+30 min", 1800), by("+3 h", 10_800)),
    make("div", { className: "row" }, ...(back === null ? [button("Jetzt", () => set(step * Math.ceil(Date.now() / 1000 / step)))] : []), button("Übernehmen", () => {
      box.close();
      input.value = local(time);
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, { className: "main" })),
  );
}

/** Ein Tag aus vielen Jahren: Jahr, Monat und Tag in Schritten */
function calendar(input: HTMLInputElement) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  let day = input.value || input.max;
  const big = make("strong");
  const draw = () => (big.textContent = new Date(`${day}T12:00:00Z`).toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric" }));
  const by = (name: string, years: number, months: number, days: number) =>
    hold(button(name, () => {}), () => {
      const [y, m, d] = day.split("-").map(Number);
      // Der 31. wird im kürzeren Monat zum letzten
      const end = new Date(Date.UTC(y + years, m + months, 0)).getUTCDate();
      const next = iso(new Date(Date.UTC(y + years, m - 1 + months, Math.min(d, end) + days, 12)));
      day = next < input.min ? input.min : next > input.max ? input.max : next;
      draw();
    });
  draw();
  const box = sheet(
    caption(input),
    make("div", { className: "clock" }, big),
    ...([["Jahr", 1, 0, 0], ["Monat", 0, 1, 0], ["Tag", 0, 0, 1]] as const).map(([name, y, m, d]) => make("div", { className: "clock" }, by(`− ${name}`, -y, -m, -d), by(`+ ${name}`, y, m, d))),
    make("div", { className: "row" }, button("Übernehmen", () => {
      box.close();
      input.value = day;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, { className: "main" })),
  );
}

/** Gedrückt halten wiederholt */
function hold(b: HTMLButtonElement, run: () => void, done = () => {}) {
  let timer = 0;
  let held = false;
  const again = () => ((held = true), run(), (timer = window.setTimeout(again, 110)));
  b.onpointerdown = (e) => {
    held = false;
    if (!e.button) timer = window.setTimeout(again, 500);
  };
  // Beim Finger kommt „leave“ schon vor dem Klick
  b.onpointerup = b.onpointerleave = b.onpointercancel = () => {
    clearTimeout(timer);
    if (held) done();
  };
  b.onclick = () => {
    if (!held) run();
    done();
    held = false;
  };
  return b;
}
let count = 0;
/** Zahlenfeld mit − und +. Ausgewertet wird, wenn der Finger loslässt */
function stepper(input: HTMLInputElement) {
  if (input.parentElement?.classList.contains("stepper")) return;
  const digits = (input.step.split(".")[1] ?? "").length;
  let was = input.value;
  const by = (sign: number) => () => {
    const [min, max] = [input.min === "" ? -Infinity : Number(input.min), input.max === "" ? Infinity : Number(input.max)];
    const v = (input.valueAsNumber || 0) + sign * (Number(input.step) || 1);
    input.value = Math.min(max, Math.max(min, v)).toFixed(digits);
  };
  const done = () => {
    if (input.value === was) return;
    was = input.value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  // Sonst gehörte die Beschriftung zum ersten Knopf, und ein Tipp auf sie verstellte den Wert
  const label = input.closest("label");
  if (label) label.htmlFor = input.id ||= `zahl-${++count}`;
  const box = make("span", { className: "stepper" });
  input.replaceWith(box);
  box.append(hold(button("−", () => {}, { ariaLabel: "Weniger" }), by(-1), done), input, hold(button("+", () => {}, { ariaLabel: "Mehr" }), by(1), done));
}

export function startTouch() {
  const root = document.documentElement;
  const on = () => root.classList.add("touch");
  if (kiosk || matchMedia("(any-pointer: coarse)").matches) on();
  addEventListener("touchstart", on, { passive: true, once: true });

  // Statt der Fenster des Browsers. Am Pi auch mit der Maus: Mancher Bildschirm meldet sich dort als eine
  const special = (e: Event) => (e.target as Element).closest?.<HTMLSelectElement | HTMLInputElement>("select, input[type=datetime-local], input[type=date]");
  const open = (e: Event) => {
    const f = special(e);
    if (!f || f.disabled) return;
    e.preventDefault();
    if (f instanceof HTMLSelectElement) choose(f);
    else if (f.type === "date") calendar(f);
    else clock(f);
  };
  let from = [0, 0];
  addEventListener("touchstart", (e) => (from = [e.touches[0].clientX, e.touches[0].clientY]), { passive: true });
  addEventListener("touchend", (e) => {
    const t = e.changedTouches[0];
    if (Math.hypot(t.clientX - from[0], t.clientY - from[1]) < 10) open(e);
  }, { passive: false });
  if (kiosk) addEventListener("mousedown", (e) => !e.button && open(e));

  // Zahlenfelder entstehen immer wieder neu
  const dress = () => root.classList.contains("touch") && document.querySelectorAll<HTMLInputElement>("input[type=number]").forEach(stepper);
  new MutationObserver(dress).observe($("panel"), { childList: true, subtree: true });
  dress();

  if (!kiosk) return;
  // Kein Adressfeld, kein Zurück: Nichts darf aus der Seite hinausführen
  addEventListener("contextmenu", (e) => e.preventDefault());
  addEventListener("click", (e) => {
    const a = (e.target as Element).closest?.<HTMLAnchorElement>("a[href]");
    if (!a || e.defaultPrevented || a.download) return;
    e.preventDefault();
    const url = new URL(a.href);
    if (url.origin !== location.origin) return toast(`Am Handy öffnen: ${url.hostname}`);
    sheet(a.textContent || "Text", make("iframe", { src: a.href, title: a.textContent ?? "" }));
  });
}
/** Meldet sich der Bildschirm des Pi als Maus, gehen Wischen und Zoomen mit zwei Fingern nicht */
export const mouseOnly = () => kiosk && !navigator.maxTouchPoints;

/** Expertenmodus: Ohne ihn zeigt die Seite nur, was man für einen Törn braucht. `.expert-only` blendet style.css aus */
import { make } from "./dom.ts";

const KEY = "sailrouting-experte";
const listeners: (() => void)[] = [];
export const expert = () => document.body.classList.contains("expert");
/** Nach dem Umschalten aufrufen */
export const onExpert = (f: () => void) => void listeners.push(f);

function set(on: boolean) {
  document.body.classList.toggle("expert", on);
  document.querySelectorAll<HTMLInputElement>(".expert-switch input").forEach((i) => (i.checked = on));
}
export function expertSwitch() {
  const input = make("input", { type: "checkbox", checked: expert() });
  input.setAttribute("role", "switch");
  input.onchange = () => {
    localStorage.setItem(KEY, input.checked ? "1" : "");
    set(input.checked);
    listeners.forEach((f) => f());
  };
  return make("label", { className: "field expert-switch" }, make("span", {}, "Expertenmodus", make("small", { textContent: "Grenzen, Sperrflächen, Wetterebenen, alle Messwerte und Einrichtung" })), input);
}
set(localStorage.getItem(KEY) === "1");

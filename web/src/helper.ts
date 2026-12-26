/** Zugang zu Claude oder Gemini: an Bord liegt der Schlüssel auf dem Pi, sonst in diesem Browser */
import { attempt, button, field, make, toast } from "./dom.ts";
import { models, PROVIDERS, type Line, type Provider } from "./pilot.ts";
import { api } from "./sync.ts";

interface Choice {
  provider: Provider | "";
  models: Partial<Record<Provider, string>>;
  has: Record<Provider, boolean>;
}
const KEY = "sailrouting-hilfe";
const HOMES: Record<Provider, string> = { claude: "https://api.anthropic.com", gemini: "https://generativelanguage.googleapis.com" };
type Own = { provider: Provider | ""; models: Choice["models"]; keys: Partial<Record<Provider, string>> };
const own = (): Own => ({ provider: "", models: {}, keys: {}, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") });

export function startHelper(board: boolean) {
  const load = async (): Promise<Choice> => {
    if (board) return api<Choice>("ai");
    const o = own();
    return { provider: o.provider, models: o.models, has: { claude: !!o.keys.claude, gemini: !!o.keys.gemini } };
  };
  async function store(c: { provider: Provider; model?: string; key?: string }) {
    if (board) return void (await api("ai", "PUT", c));
    const o = own();
    o.provider = c.provider;
    if (c.model !== undefined) o.models[c.provider] = c.model;
    if (c.key !== undefined) o.keys[c.provider] = c.key;
    if (!o.keys[c.provider]) delete o.keys[c.provider];
    localStorage.setItem(KEY, JSON.stringify(o));
  }
  const reach = (provider: Provider, model: string): Line =>
    board ? { provider, model, base: new URL(`api/ai/${provider}`, location.href).href, key: "bord" } : { provider, model, base: HOMES[provider], key: own().keys[provider] ?? "" };

  /** Fertiger Zugang oder null */
  async function line(): Promise<Line | null> {
    const c = await load();
    const p = c.provider || (["claude", "gemini"] as const).find((n) => c.has[n]);
    return p && c.has[p] ? reach(p, c.models[p] || PROVIDERS[p].model) : null;
  }

  /** Einstellungen, für „Boot“ und für die erste Benutzung */
  function form(done: () => void) {
    const box = make("div", { className: "helper" });
    let picked: Provider | null = null;
    async function draw() {
      const c = await load().catch(() => null);
      if (!c) return box.replaceChildren(make("p", { className: "error", textContent: "Keine Verbindung zum Bordserver" }));
      const p: Provider = picked ?? (c.provider || "claude");
      const info = PROVIDERS[p];
      const key = make("input", { type: "password", autocomplete: "off", placeholder: c.has[p] ? "gespeichert" : info.key });
      const model = make("select", {}, new Option(c.models[p] || info.model));
      model.onchange = () => void attempt(store({ provider: p, model: model.value }), "Gespeichert").then(done);
      if (c.has[p]) {
        void models(reach(p, "")).then(
          (list) => {
            const now = c.models[p] || info.model;
            model.replaceChildren(...(list.some(([id]) => id === now) ? [] : [new Option(now, now, true, true)]), ...list.map(([id, name]) => new Option(name, id, id === now, id === now)));
          },
          () => {},
        );
      }
      const connect = button("Verbinden", async () => {
        const text = key.value.trim();
        if (!text && !c.has[p]) return toast("Bitte den Schlüssel eintragen");
        connect.disabled = true;
        connect.textContent = "Prüft …";
        const check = store({ provider: p, ...(text ? { key: text } : {}) })
          .then(() => models(reach(p, "")))
          .catch(async (e: Error) => {
            // Ein falscher Schlüssel soll nicht als eingerichtet gelten. Ohne Internet bleibt er stehen
            const wrong = e.message.startsWith("Der Schlüssel");
            if (wrong && text) await store({ provider: p, key: "" });
            throw wrong ? e : new Error(`Gespeichert, aber nicht geprüft: ${e.message}`);
          });
        await attempt(check, `Mit ${info.name} verbunden`);
        await draw();
        done();
      }, { className: "main" });
      box.replaceChildren(
        make("div", { className: "row pick", role: "group", ariaLabel: "Anbieter" }, ...(["claude", "gemini"] as const).map((n) => button(PROVIDERS[n].name, () => ((picked = n), void draw()), { ariaPressed: String(n === p) }))),
        field("Schlüssel", c.has[p] ? "Gespeichert" : `Gibt es auf ${info.keys}`, key),
        ...(c.has[p] ? [field("Modell", "", model)] : []),
        make("div", { className: "row" }, connect, ...(c.has[p] ? [button("Trennen", () => void attempt(store({ provider: p, key: "" })).then(draw).then(done))] : [])),
        make("p", { className: "hint", textContent: `${info.name} rechnet Anfragen über den Schlüssel ab, unabhängig von einem Abo der App. ${board ? "Der Schlüssel bleibt auf dem Pi. Wer im Bord-WLAN ist, kann die Hilfe mitbenutzen." : "Der Schlüssel bleibt in diesem Browser. Auf fremden Geräten nicht eintragen."} An ${info.name} gehen eure Frage, der Törn, eure Grenzen, die Vorhersage und an Bord die Position.` }),
      );
    }
    void draw();
    return box;
  }
  return { line, form };
}

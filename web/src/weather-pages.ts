/** Wetterseiten anderer. An Bord hebt der Pi jede geöffnete als Bild auf, dann geht sie auch ohne Internet */
import { attempt, button, make, toast } from "./dom.ts";
import { ago } from "./origins.ts";
import { api, newId } from "./sync.ts";

interface Page {
  id: string;
  name: string;
  url: string;
  by: string;
  live?: boolean;
  embed?: string;
  own?: boolean;
  time?: number | null;
  error?: string | null;
}
/** Jünger wird beim Öffnen nicht neu geholt */
const FRESH = 30 * 60;
/** Am Bildschirm des Pi gibt es keine Adresszeile und keinen Weg zurück: dort keine fremden Seiten im eigenen Fenster */
const kiosk = location.hostname === "127.0.0.1";

export function startPages(board: boolean) {
  const box = make("section", { id: "pages", className: "card" });
  let list: Page[] = [];
  const busy = new Set<string>();
  /** Zeichnet die offene Seite neu */
  let inside: (() => void) | null = null;
  const age = (p: Page) => (p.time ? ago(Math.max(0, Date.now() / 1000 - p.time)) : "");
  const old = (p: Page) => (age(p) === "jetzt" ? "von eben" : `vor ${age(p)}`);
  const image = (p: Page) => `api/weather/${p.id}/image?${p.time}`;
  const outside = (p: Page) => make("a", { href: p.url, target: "_blank", rel: "noopener", textContent: "Im Browser öffnen" });

  async function refresh() {
    try {
      list = board ? await api<Page[]>("weather") : await fetch("wetterseiten.json").then((r) => r.json());
    } catch {
      // Beim nächsten Öffnen wieder
    }
    draw();
  }
  async function load(p: Page) {
    if (busy.has(p.id)) return;
    busy.add(p.id);
    draw();
    // Den Grund nennt die Liste
    await api(`weather/${p.id}`, "POST").catch(() => {});
    busy.delete(p.id);
    await refresh();
  }
  async function all() {
    const wanted = list.filter((p) => !p.live);
    wanted.forEach((p) => busy.add(p.id));
    for (const p of wanted) {
      busy.delete(p.id);
      await load(p);
    }
    const missing = wanted.filter((p) => list.find((q) => q.id === p.id)?.error);
    toast(missing.length ? `${wanted.length - missing.length} von ${wanted.length} geholt` : "Alle geholt, jetzt auch ohne Internet da");
  }

  /** Eigenes Bildschirmfoto vom Handy, für alle an Bord */
  function shelve(p: Page, done: (error: string) => void) {
    const input = make("input", { type: "file", accept: "image/png,image/jpeg,image/webp" });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const r = await fetch(`api/weather/${p.id}/image`, { method: "PUT", body: file }).catch(() => null);
      if (r?.ok) await refresh();
      done(r?.ok ? "" : ((await r?.json().catch(() => null))?.error ?? (r ? "Das Bild ist zu groß" : "Keine Verbindung zum Pi")));
    };
    return make("label", { className: "file" }, "Bildschirmfoto ablegen", input);
  }

  function open(id: string) {
    const get = () => list.find((p) => p.id === id);
    const note = make("small", { role: "status" });
    const acts = make("span", { className: "row" });
    const body = make("div", { className: "sheet-body", tabIndex: 0 });
    let live = !get()!.time;
    let shown = "";
    const box = make("dialog", { id: "page", ariaLabel: get()!.name }, make("header", {}, make("h2", { textContent: get()!.name }), note, button("Schließen", () => box.close()), acts), body);
    inside = () => {
      const p = get();
      if (!p) return box.close();
      const loading = busy.has(id);
      const stand = p.time ? `Stand ${old(p)}` : "";
      note.textContent = p.live && live && p.embed ? "Live aus dem Internet" : loading ? [stand, "neue wird geholt …"].filter(Boolean).join(", ") : [stand, p.error ? `Nicht erneuert: ${p.error}` : ""].filter(Boolean).join(". ");
      note.classList.toggle("bad", !loading && !!p.error);
      acts.replaceChildren(
        ...(p.live ? (p.embed && p.time ? [button(live ? "Abgelegtes Bild" : "Live", () => ((live = !live), inside!()))] : []) : [button("Neu holen", () => void load(p), { disabled: loading })]),
        ...(kiosk ? [] : [outside(p), ...(p.live ? [shelve(p, (error) => {
          // Meldungen am Bildrand lägen hinter diesem Fenster
          live &&= error !== "";
          inside?.();
          if (error) note.textContent = error;
        })] : [])]),
      );
      // Nur bei neuem Inhalt, sonst springt die Seite beim Lesen
      const want = p.live && live ? "live" : p.time ? image(p) : loading ? "wait" : "none";
      if (want === shown) return;
      shown = want;
      const text = (t: string) => make("p", { className: "hint", textContent: t });
      body.replaceChildren(
        want === "live"
          ? p.embed ? make("iframe", { src: p.embed, title: p.name }) : text(kiosk ? `${p.name} lässt sich nur am Handy öffnen. Legt ihr dort ein Bildschirmfoto ab, steht es auch hier.` : `Öffnet ${p.name} im Browser. Macht ein Bildschirmfoto und legt es hier ab, dann haben es alle an Bord auch ohne Internet.`)
          : p.time ? make("img", { src: image(p), alt: `${p.name}, ${stand}` })
            : text(loading ? "Der Pi holt die Seite. Das dauert bis zu einer Minute." : "Noch nicht geholt. Dafür braucht der Pi einmal Internet."),
      );
    };
    box.onclose = () => {
      box.remove();
      inside = null;
    };
    document.body.append(box);
    const p = get()!;
    inside();
    box.showModal();
    if (!p.live && (!p.time || Date.now() / 1000 - p.time > FRESH)) void load(p);
  }

  function add() {
    const name = make("input", { type: "text", placeholder: "Name", ariaLabel: "Name der Seite", required: true, maxLength: 80 });
    const url = make("input", { type: "url", placeholder: "https://", ariaLabel: "Adresse", required: true });
    const form = make("form", { className: "add-page" }, name, url, make("button", { type: "submit", textContent: "Hinzufügen" }));
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (await attempt(api(`weather/${newId()}`, "PUT", { name: name.value, url: url.value }), "Seite hinzugefügt")) {
        form.reset();
        await refresh();
      }
    };
    return form;
  }
  const own = make("details", {}, make("summary", { textContent: "Eigene Seite hinzufügen" }), add(), make("p", { className: "hint", textContent: "Für Seiten, die ohne Anmeldung zu lesen sind. Manche Anbieter erlauben keinen Abruf durch Programme, das steht in ihren Nutzungsbedingungen." }));
  const rows = make("ul", { className: "pages" });
  const fetchAll = button("Alle für unterwegs holen", () => void all(), { className: "fetch-all" });
  box.append(
    make("h2", { textContent: "Wetterseiten" }),
    make("p", { className: "hint", textContent: board ? "Einmal mit Internet geöffnet, bleiben sie auf dem Pi und sind auf allen Geräten an Bord auch ohne Internet da." : "Öffnen sich im Browser. An Bord hebt der Pi sie für unterwegs auf." }),
    rows,
    ...(board ? [fetchAll, own] : []),
  );

  function draw() {
    fetchAll.disabled = busy.size > 0;
    rows.replaceChildren(
      ...list.map((p) => {
        const text = [make("b", { textContent: p.name }), make("small", { textContent: p.by })];
        if (!board) return make("li", {}, make("a", { className: "page", href: p.url, target: "_blank", rel: "noopener" }, make("span", {}, ...text), make("i", { textContent: "↗" })));
        const state = busy.has(p.id) ? "wird geholt …" : p.time ? old(p) : p.live ? "live" : p.error ? p.error : "noch nicht geholt";
        const entry = make("button", { type: "button", className: "page", onclick: () => open(p.id) }, make("span", {}, ...text), make("i", { textContent: state }));
        const drop = button("✕", () => void attempt(api(`weather/${p.id}`, "DELETE"), `„${p.name}“ gelöscht`).then(refresh), { ariaLabel: `${p.name} löschen` });
        return make("li", {}, entry, ...(p.own ? [drop] : []));
      }),
    );
    inside?.();
  }
  void refresh();
  return { box, refresh };
}

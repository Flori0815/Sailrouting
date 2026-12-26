/** „Aufs Handy“: QR-Codes, mit denen die Crew den Router oder den Plotter öffnet */
import { $, attempt, button, make } from "./dom.ts";
import type { System } from "./origins.ts";

const HOMEPAGE = "https://flori0815.github.io/Sailrouting/";

export async function qr(url: string, alt: string) {
  const { default: qrcode } = await import("qrcode-generator");
  const code = qrcode(0, "M");
  code.addData(url);
  code.make();
  return make("img", { className: "qr", src: code.createDataURL(6, 24), alt });
}

/** Adresse einer Seite auf dem Pi. Er selbst nennt sich „localhost“, damit fängt ein Handy nichts an */
export const onPi = (s: System, path = "") => `http://${s.address ?? location.hostname}${location.port && `:${location.port}`}/${path}`;

export function startShare(system: () => System | null) {
  const sheet = $<HTMLDialogElement>("sheet");
  const card = async (title: string, note: string, url: string) =>
    make("section", {}, ...(title ? [make("h3", { textContent: title })] : []), await qr(url, `QR-Code zu ${url}`), make("p", {}, note, make("br"), make("a", { href: url, target: "_blank", textContent: url.replace(/^https?:\/\/|\/$/g, "") })));

  $("share").onclick = () =>
    void attempt(
      (async () => {
        const s = system();
        const home = s ? HOMEPAGE : location.origin + location.pathname;
        const cards = await Promise.all([
          card(s ? "Router, überall" : "", "Mit der Handykamera scannen. Braucht Internet, aber kein Konto.", home),
          ...(s ? [card("Plotter, an Bord", "Im WLAN des Boots, auch ohne Internet: Karte, Instrumente und Logbuch.", onPi(s))] : []),
        ]);
        sheet.replaceChildren(
          make("header", {}, make("h2", { id: "sheet-title", textContent: "Aufs Handy" }), button("Schließen", () => sheet.close())),
          make("div", { className: "codes" }, ...cards),
          make("p", { className: "hint", textContent: "Danach im Menü des Browsers „Zum Startbildschirm“ oder „Zum Home-Bildschirm“ wählen, dann liegt die Seite neben den Apps." }),
          // Vom eigenen Handy weitergeben; ohne https kennt der Browser das nicht. Abbrechen ist kein Fehler
          ...("share" in navigator ? [button("Link verschicken", () => void navigator.share({ title: "Törnplaner Obrigado", url: home }).catch(() => {}), { className: "main" })] : []),
        );
        if (!sheet.open) sheet.showModal();
        sheet.scrollTop = 0;
      })(),
    );
}

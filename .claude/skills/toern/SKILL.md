---
name: toern
description: Plant Segeltörns für die Obrigado mit dem eigenen Router, Wetter von DWD und BSH und dem Seewetterbericht. Benutzen, wenn jemand wissen will, wann oder wohin gesegelt werden kann, wie das Wetter unterwegs wird oder welche Route die beste ist.
---

# Törn planen

Du führst den fertigen Router selbst aus. Er liegt gebaut neben der Homepage, es ist nichts zu kompilieren.

1. Laden, in einen Ordner außerhalb des Repos:

   ```sh
   curl -fsSL https://flori0815.github.io/Sailrouting/toern.mjs -o "${TMPDIR:-/tmp}/toern.mjs"
   node "${TMPDIR:-/tmp}/toern.mjs"
   ```

   Ohne weitere Angaben nennt er Regeln, Häfen, Werkzeuge und Grenzen. Diese Regeln gelten für dich. Er braucht Node 20 oder neuer und Zugriff auf `flori0815.github.io`. Ist der gesperrt, sag das und erfinde keine Zahlen.

2. Fragen klären und rechnen. Üblich ist: `current_trip` für die Reichweite der Vorhersage, `sea_report`, `compare_departures`, dann `plan_route` für die besten.

   ```sh
   node "${TMPDIR:-/tmp}/toern.mjs" compare_departures '{"points":[{"name":"Schilksee"},{"name":"Marstal"}],"from":"2026-07-01T06:00+02:00","to":"2026-07-01T12:00+02:00","step_hours":2}'
   ```

   Nennt die Crew eigene Grenzen, kommen sie als drittes Argument dazu: `'{"maxWind":20}'`.

3. Mit `propose` abschließen. Das Ergebnis enthält einen `link`. Er öffnet den Vorschlag im Planer, wo die Crew ihn ansieht und übernimmt.

Antworte kurz und auf Deutsch: wohin, wann los, wann da, warum so, worauf achten, dann der Link als anklickbarer Text. Steht `verdict` auf „Über euren Grenzen“ oder gibt es eine Warnung, kommt das zuerst.

## Auf den Pi

Nur wenn die Crew es ausdrücklich will und ihr privates Logbuch-Repo in dieser Sitzung liegt: `saved_route` aus dem Ergebnis von `propose` dort als `routes/<id>.json` speichern und in `main` ablegen. Der Pi und die Homepage zeigen sie dann unter „Gespeicherte Routen“. Sonst nichts in diesem Repo ändern und seinen Namen nirgends öffentlich nennen.

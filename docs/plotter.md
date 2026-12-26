# Plotter an Bord

Ein Raspberry Pi 5 mit Touchscreen zeigt Seekarte, Instrumente, AIS, Törnplaner und Logbuch. Jedes Handy oder Tablet im Bordnetz sieht im Browser dasselbe. **Nicht zur Navigation:** Amtliche Karten und der eingebaute Plotter bleiben maßgeblich.

## Einrichten

1. Raspberry Pi OS (64 Bit, mit Desktop) auf die Karte schreiben. Im Imager den Rechner `obrigado` nennen, WLAN und Zeitzone eintragen.
2. Am Pi, mit Internet:

   ```sh
   curl -fsSL https://flori0815.github.io/Sailrouting/install.sh | sudo bash
   sudo reboot
   ```

3. Danach startet der Bildschirm im Plotter. Andere Geräte öffnen `http://obrigado.local/`.
4. Unter „Boot“ das Gateway eintragen, zum Beispiel `192.168.1.1:1000`. „Bordnetz absuchen“ findet es oft selbst. Die Adresse steht in der Oberfläche des Gateways, üblich sind Port 10110 oder 1000.
5. Die Seekarte (rund 550 MB) lädt beim ersten Mal von selbst. Das am besten zu Hause erledigen.

Zum Ausprobieren ohne Boot gibt es unter „Boot“ den Übungsbetrieb.

## Bedienen

Fünf Ansichten, in der Reihenfolge eines Törns, an Bord und auf der Homepage gleich:

| | |
|---|---|
| **Planen** | Von, Nach, Ablegen. Der Router rechnet sofort und sagt, ob der Törn in euren Grenzen liegt. Oder planen lassen |
| **Überblick** | Die ganze Vorbereitung auf einer Seite: Wetter unterwegs, Seewetterbericht, Licht, Häfen am Weg, Liste zum Abhaken. Auch zum Drucken |
| **Fahrt** | Nur an Bord: nächster Wegpunkt, Wind, vier große Werte, Karte. Den Rest zeigt „Mehr Werte“ |
| **Logbuch** | Eintragen und nachlesen |
| **Boot** | Herkunft aller Daten, Einrichten |

Oben rechts steht immer, wie alt Wetter, GPS und Karte sind. Antippen zeigt zu jeder Angabe Urheber, Weg, Alter und Grenzen. In „Fahrt“ geht das auch mit einem Tipp auf den Wert.

## Planen mit Claude oder Gemini

Die Hilfe bekommt den Router, die Vorhersage und den Seewetterbericht als Werkzeuge und zeigt Vorschläge als Karten. Die Zahlen darauf rechnet der Router. Sie kann weder eure Grenzen ändern noch eine Route starten; erst „Übernehmen“ setzt sie in den Planer.

- **Mit Schlüssel:** unter „Boot“, „Claude oder Gemini“. Schlüssel gibt es auf platform.claude.com und aistudio.google.com; Anfragen kosten extra, unabhängig von einem Abo der App. An Bord liegt der Schlüssel nur auf dem Pi (`ai.json`, nur für den Dienst lesbar), auf der Homepage im Browser. Das geht nur mit Internet.
- **Ohne Schlüssel, in der Claude-App:** unter Code dieses Repo öffnen und schreiben, was ihr vorhabt. Claude lädt den gebauten Planer (`toern.mjs`, liegt neben der Homepage), rechnet selbst mit derselben Vorhersage und schickt einen Link, der den Vorschlag im Planer öffnet. Das läuft über das Abo. Die Anleitung für Claude steht in `.claude/skills/toern/SKILL.md`. Die Umgebung muss `flori0815.github.io` erlauben.
- **Ohne Schlüssel, mit Kopieren:** „Einrichten“, „Auftrag kopieren“, in die App einfügen und die Antwort zurückholen.
- An den Anbieter gehen Frage, Törn, Grenzen, Vorhersage und an Bord die Position. Kein Logbuch, kein Name.
- Lehnt ein Filter bei Claude eine Anfrage ab, springt dort ein anderes Modell ein. Claude Opus 5.6 setzt voraus, dass Anthropic die Anfragen 30 Tage speichern darf.

## Logbuch abgleichen

Das Logbuch liegt als private Ablage auf GitHub. Der Pi schreibt zuerst auf seine Karte und gleicht ab, sobald Internet da ist.

- **Pi:** Unter „Boot“ die SSH-Adresse des privaten Repos eintragen, „Schlüssel für GitHub zeigen“ und ihn dort unter Settings, Deploy keys mit Schreibrecht eintragen.
- **Homepage:** Unter „Boot“ einen „Fine-grained token“ eintragen, der nur dieses eine Repo lesen und schreiben darf (Contents). Er bleibt im Browser. Alle Seiten unter derselben Adresse `….github.io` teilen sich diesen Speicher, dort also keine fremden Seiten veröffentlichen.

Abgeglichen werden Einträge, gespeicherte Routen und die Tracks der Tage mit mehr als 0,3 sm.

## Was sich von selbst erneuert

| | wann | ohne Internet |
|---|---|---|
| Programm | alle 30 min aus den Releases dieses Repos | bisherige Fassung |
| Vorhersage | alle 20 min von der Homepage | letzter Stand, zu Beginn der aus dem Paket |
| Logbuch | laufend | wartet auf dem Pi |
| Seekarten | alle 30 Tage | letzter Stand |

Ein Update prüft die Prüfsumme und danach, ob die neue Fassung antwortet. Sonst kommt die alte zurück. Unterwegs (über 1 kn, aktive Route oder Ankerwache) ändert sich nichts.

## Annahmen und Grenzen

- Voreinstellung der Alarme, unter „Boot“ änderbar: Tiefe unter 2,5 m, Schiff näher als 0,3 sm innerhalb von 12 min, Wegpunkt erreicht bei 0,05 sm. Das sind Setzungen.
- Werte, die 10 s ausbleiben, verschwinden aus der Anzeige.
- „Polare“ ist die Fahrt aus der Simulation für den gemessenen Wind und die vorhergesagten Wellen. Bei Wellen von der Seite und von achtern bremst sie vermutlich zu wenig.
- Der Plotter sendet nichts an den Autopiloten und nichts ins Bordnetz.
- Im Bordnetz gibt es keine Anmeldung: Wer im WLAN ist, kann alles bedienen, auch die Planungshilfe auf eure Rechnung.
- Ton kommt aus dem Gerät, das die Seite zeigt. Handys spielen ihn erst nach einer Berührung ab und nur bei eingeschaltetem Bildschirm.

## Aufbau

`bord/` ist der Server in Rust: NMEA 0183 und AIS lesen, Lage und Alarme, Track, Karten, Logbuch, Update. `web/` ist die Oberfläche in TypeScript und dieselbe wie auf der Homepage; der Törnplaner rechnet mit `router/` im Browser.

```sh
cd web && npm run build && cd ../bord
cargo run -- serve --demo --web ../web/dist --port 8080
```

Prüfen: `cargo test` in `bord/`, danach `npm run smoke` in `web/`.
Dienste am Pi: `systemctl status obrigado`, `journalctl -u obrigado-update`.

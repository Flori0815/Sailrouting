# Obrigado: Törnplaner und Plotter

- **Homepage:** https://flori0815.github.io/Sailrouting/ mit Wetterrouting, ohne eigene Technik an Bord
- **An Bord:** dieselbe Seite vom Raspberry Pi, dazu Seekarte offline, Instrumente, AIS, Alarme und Logbuch: [docs/plotter.md](docs/plotter.md)

Wetterrouting nur für die Obrigado (Dehler 37 CR). Sucht die schnellste Route aus Wind, Seegang und Strom und sagt dazu, welche Segel wann stehen. Läuft ganz im Browser. **Nicht zur Navigation.**

## Woher die Daten kommen

| | Quelle | Reichweite |
|---|---|---|
| Wind, Böen | DWD ICON-D2 (2 km), danach ICON-EU (7 km) | 48 h, 5 Tage |
| Wellen | DWD CWAM (900 m), außerhalb EWAM (5 km), danach GWAM (25 km) | 78 h, 5 Tage |
| Strom | BSH, Oberflächenströmung: Elbe bis Hamburg 90 m, Küste, Belte und westliche Ostsee 900 m, sonst 5 km | 3 Tage (Elbe 2), danach die Tide von einem Tag davor |
| Wasserstand | BSH, Messung und Vorhersage an rund 135 Pegeln | rund 3 Tage |
| Seewetterbericht, Warnungen | DWD Seewetterdienst, im Wortlaut | 1 bis 5 Tage |
| Karte, Tiefen, Sperrgebiete | freenauticalchart.net aus Daten des BSH | deutsche Gewässer |
| Fahrt je Segel, Schaukeln | [SailSim](https://github.com/Flori0815/SailSim) | 3 bis 35 kn, Wellen bis 4 m |

`tools/forecast.py` holt die GRIB-Dateien und macht daraus rund 13 MB kleine Raster (davon 5 MB Elbe, die nur lädt, wer dort fährt). Das läuft alle 3 Stunden als GitHub-Aktion (`pages.yml`), denn DWD und BSH lassen den Browser nicht direkt an ihre Dateien. Im Repo landet davon nichts.

**Modelle übereinander:** Der Router nimmt an jedem Ort das feinste Stromraster, das dort Wasser kennt, und blendet an dessen Rand ins nächstgröbere über. Die Reihenfolge ergibt sich aus der Maschenweite. Ein weiteres Detailmodell braucht nur einen Eintrag in `tools/forecast.py` (Name `current_…`). Auf der Elbe weicht das grobe Modell im Mittel um 0,6 bis 0,9 kn vom feinen ab, und oberhalb von Pagensand kennt es fast kein Wasser (27.12.2026). Darum gilt das feine auch noch nach seinem Ende, mit der Tide von 24,8 h davor: Das lag nur 0,2 bis 0,3 kn daneben.

**Wasserstand** steht im Überblick, bezogen auf Kartennull. Die Suche rechnet nicht damit: Sie nimmt die Tiefen der Karte. Danach steht je Abschnitt die geringste Tiefe aus Karte und Pegel.

`tools/chart.py` rechnet die Tiefenkarte (`data/chart.bin.gz`, Zellen von rund 90 m). Nur bei neuen Karten von Hand starten.

Jede Angabe nennt in der Oberfläche Urheber, Weg und Alter (`web/src/origins.ts`). Claude Code kann den Planer selbst ausführen: `/toern` ([Anleitung](.claude/skills/toern/SKILL.md)). Bedienung: [docs/plotter.md](docs/plotter.md#bedienen).

## Wie gesucht wird

`router/` ist in Rust geschrieben und läuft als WASM.

1. **Seeweg:** kürzester Weg über die Tiefenkarte. Er zeigt der Suche die Engstellen und gibt eine untere Schranke für die Restzeit.
2. **Suche (A\*):** Zustände aus Ort, Zeit, Segel und Bug rücken in der Reihenfolge ihrer frühesten möglichen Ankunft vor, in 36 Richtungen und auf den besten Winkeln nach Luv und Lee. Je Zelle und Bug zählt nur der beste Weg. Klassische Isochronen (qtVlm, OpenCPN) stutzen ihre Front nach Sektoren und verlieren an Inseln und in Fahrwassern leicht Wege.
3. **Glätten:** überflüssige Wegpunkte entfallen, die übrigen werden verschoben, solange es Zeit spart. Der Törnplan entsteht durch Nachrechnen in Schritten von 0,5 sm.

Ändert die Crew die Route auf der Karte oder zeichnet sie selbst, entfallen Suche und Glätten: Der Router rechnet dann genau ihre Linie nach und markiert Abschnitte über Land, Flach oder Sperrflächen ([Bedienung](docs/plotter.md)).

Für jeden Schritt zählt der Wind über dem Wasser, also mit Strom, und die Wellenperiode im bewegten Wasser. Von acht Segelstellungen gewinnt die schnellste, die auch in der vorhergesagten Böe unter der Grenze der Krängung bleibt; die Fahrt gilt für den mittleren Wind. Raumschots zählt dafür die Krängung bei halbem Wind: Vor dem Wind liegt das Boot auch mit zu viel Tuch kaum, muss aber anluven können. Im SailSim lief es mit dem Segel für den mittleren Wind in Böen oft aus dem Ruder, etwa bei 75° und 14 kn mit Böen von 21 kn. Passt kein Segel, meldet es der Törnplan.

„Wann ablegen?“ rechnet alle 30 min eine Abfahrt, auf bis zu vier Kernen, solange Wind, Wellen und Strom bis zur Ankunft vorliegen. Meist endet das mit dem Strom nach knapp 3 Tagen.

Unter „Anderes Wetter“ (Expertenmodus) gibt es statt der Vorhersage vergangenes oder erfundenes.

**Vergangen** (`web/src/past.ts`): Tag wählen, dann rechnet alles mit Wind und Wellen dieses Tags und der drei danach. Ein anderer Tag im Feld „Ablegen“ lädt nach. Die Daten holt der Browser vom Archiv [Open-Meteo](https://open-meteo.com/) (CC BY 4.0, frei für nicht gewerbliche Nutzung), nur für das Gebiet der Route und nur auf Wunsch. Dabei gehen Route-Umgebung und Datum dorthin, sonst nichts. Wind: ECMWF IFS mit 9 km ab 2017, davor ERA5 mit 25 km. Wellen: Modelle der Wetterdienste ab 2022, davor ERA5 mit 50 km. **Strom fehlt**, den gibt es im Archiv für vergangene Jahre nicht; in Elbe und Nordsee stimmen die Zeiten deshalb nicht.

**Erfunden** ersetzt Wind und Wellen durch gleichmäßigen Wind, eine Front oder ein Tief (`web/src/weather.ts`). Die Formen sind frei gewählt, nur zum Ausprobieren. Solche Routen lassen sich nicht an den Plotter geben, und nach dem Neuladen gilt wieder die Vorhersage.

`router/tests/` vergleicht mit bekannten Lösungen: gleichmäßiger Wind mit und ohne Strom (höchstens 2 % neben der exakten Zeit), kürzester Weg um eine Mauer, Kreuz in einer Rinne, Winddreher, eine Lücke von 0,1 sm, später ablegen heißt nie früher ankommen. Die Polare muss dasselbe liefern wie `polar.js` aus SailSim.

## Annahmen und Grenzen

- Setzungen, in der Oberfläche änderbar: Mindesttiefe 2 m, Lage bis 25°, Motor unter 5 kn Wind und 1 sm um Start und Ziel mit 5,5 kn. Fest: 40 s je Wende, 60 s je Halse.
- Höher als 42° am wahren Wind fährt der Router nicht (änderbar). Die Polare ist dort zu schnell und würde in glattem Wasser mit 31 bis 36° kreuzen; zwei ORC-Messbriefe der Dehler 37 nennen 39 bis 45°.
- „Kurze Schläge“ sind ein Notbehelf, wo kein Kurs anliegt, etwa in engem Fahrwasser: Die Karte zeigt sie als gerade Linie, der Törnplan meldet sie.
- Tiefen gelten bei Kartennull, ohne Tide. Karten kennen meist nur Stufen: „2 m“ heißt 2 bis 5 m.
- Außerhalb der deutschen Karten (Dänemark) weiß der Router nur aus dem Strömungsmodell, wo Wasser ist. Solche Stücke meldet er.
- Schutzgebiete mit Befahrensregeln meldet er oder meidet sie auf Wunsch; Schutzzeiten kennt er nicht. Verkehrstrennungsgebiete, Betonnung und militärische Übungen fehlen.
- Zwischen Nord- und Ostsee geht es unter Motor durch den Nord-Ostsee-Kanal, höchstens 12 km/h und nur in der Tagfahrzeit für Sportboote (Merkblatt der GDWS, April 2026). 45 min je Schleuse sind eine Setzung. Sperrungen, Sicht und Verkehr kennt der Router nicht. Linie und Kilometer kommen aus der Seekarte (`tools/canal.py`).
- Am Wind gegen Wellen ist die Polare unsicher, siehe SailSim. Der Regler „Bremswirkung der Wellen“ steht dafür bereit.

- **Skala** von Kaffeesegeln bis No-Go (`web/src/rating.ts`): Rollen und Beschleunigung im Cockpit aus der Zeitsimulation von SailSim (`data/motion.json`, erzeugt mit `sailsim motion`). Die Grenzen 0,05, 0,10 und 0,20 g und 2,5, 3 und 6° Rollen stammen aus Nordforsk 1987 ([Lange u. a. 2024](https://doi.org/10.1088/1742-6596/2875/1/012021)) und Tello 2011 ([Iqbal u. a. 2022](https://strathprints.strath.ac.uk/81718/)). Sie gelten für größere Schiffe. Stufen für Lage und Wind, die 15 min für die ganze Route, 0,3 m und 1 m unter dem Kiel und die Reichweite der Pegel sind Setzungen. An echten Fahrten geprüft ist die Skala nicht.
- Das Urteil „Innerhalb eurer Grenzen“ vergleicht nur mit den eingestellten Grenzen. Es sagt nicht, dass die Fahrt sicher ist.
- Die Gebiete des Seewetterberichts sind grob nach der Position gewählt. Der ganze Text steht darunter.

## Bauen

```sh
pip install eccodes numpy scipy && python tools/forecast.py web/public/forecast
scripts/build_wasm.sh
cd web && npm ci && npm run dev
```

Prüfen: `cargo test --release` in `router/`, `npm test` und nach `npm run build` auch `npm run smoke` in `web/`. Route auf der Kommandozeile: `cargo run --release --example plan -- ../web/public/forecast 54.42,10.20 54.19,12.09 +6`.

Fremde Daten und Lizenzen: [THIRD_PARTY.md](THIRD_PARTY.md)

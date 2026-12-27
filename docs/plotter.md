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

Zum Ausprobieren ohne Boot gibt es die [Simulation](#simulation).

## Bedienen

Fünf Ansichten, in der Reihenfolge eines Törns, an Bord und auf der Homepage gleich:

| | |
|---|---|
| **Planen** | Route wählen: „Wetterweg“, „Selbst zeichnen“ oder „Meine Routen“. Der Router sagt sofort, ob der Törn in euren Grenzen liegt. „Abfahrten vergleichen“ sucht die beste Zeit |
| **Überblick** | Die ganze Vorbereitung auf einer Seite: Wetter unterwegs, Seewetterbericht, Licht, Häfen am Weg, Liste zum Abhaken. Auch zum Drucken |
| **Fahrt** | Nur an Bord: ob ihr im Plan seid, nächster Wegpunkt, Wind, vier große Werte, Karte |
| **Logbuch** | Eintragen und nachlesen |
| **Boot** | Herkunft aller Daten, Expertenmodus |

**Mit dem Finger:** Am Bildschirm des Pi geht alles ohne Maus und Tastatur.

- **Text:** Ein Tipp in ein Feld öffnet unten eine deutsche Tastatur, bei Zahlen einen Ziffernblock. Wer eine echte Tastatur ansteckt und tippt, sieht sie nicht mehr. Handys nehmen ihre eigene.
- **Häfen und andere Listen** öffnen sich bildschirmgroß, mit Suche und den zuletzt benutzten oben.
- **Ablegen:** Tag antippen, dann −/+ 30 min oder 3 h, oder „Jetzt“.
- **Zahlen:** − und + neben dem Feld, gedrückt halten zählt weiter.
- **Karte:** lange drücken öffnet das Menü der Stelle, zwei Finger zoomen.

Zoomen zwei Finger nicht, meldet sich der Bildschirm als Maus. „Boot“ sagt das dann. Abhilfe am Pi: Bildschirm-Einstellungen, Touchscreen, „Multitouch“. Das Installationsskript stellt es um, wenn es die Einstellung findet.

**Woher kommt die Route?** Oben in „Planen“ stehen drei Wege. Danach geht es immer gleich weiter: anpassen, speichern, Überblick, fahren.

- **Wetterweg:** Von, Nach, Ablegen. Der Router sucht den schnellsten Weg.
- **Selbst zeichnen:** Auf die Karte tippen, jeder Tipp ist der nächste Punkt. Dazu stehen Kurs und Strecke je Abschnitt. Mit Vorhersage kommen Ankunft, Segel und die Warnung vor Land und Flach dazu. Ohne Vorhersage rechnet er nur Strecke und Dauer unter Motor; Land und Flach prüft er dann nicht.
- **Meine Routen:** alle gespeicherten auf der Karte und in der Liste, die neuesten oben, nach Monaten. Antippen wählt eine aus, dann „Öffnen“ oder „Rückweg“. Ab sechs Routen gibt es eine Suche nach Ort, Name oder Monat, etwa „marstal juli“.

Zwischen „Wetterweg“ und „Selbst zeichnen“ lässt sich wechseln, ohne eines von beiden zu verlieren.

**Speichern:** Name und Knopf stehen über dem Ergebnis. Ohne eigenen Namen heißt die Route nach Start und Ziel. Eine geöffnete und geänderte Route lässt sich aktualisieren oder als neue ablegen. „Diese Route fahren“ speichert von selbst und merkt sich, wann und wie oft; Routen einer Simulation nicht. „Rückweg“ dreht eine gezeichnete Route um. Bei einem Wetterweg sucht er neu, denn dessen Knicke gelten nur für das Wetter von damals.

**Route anpassen:** Der Knopf steht beim Ergebnis.

- **Ausweichen:** die Linie anfassen und ziehen, daraus wird ein Punkt. Antippen setzt einen Punkt, ein Tipp auf einen Punkt löscht ihn oder merkt ihn als Ort. Ankunft und Umweg stehen schon beim Ziehen oben im Bild.
- **Gerechnet** werden nur Zeit, Segel und Fahrt auf eurer Linie, für das Wetter zur jeweiligen Stunde. Der Router sucht keinen neuen Weg. Liegt ein Abschnitt nicht an, rechnet er mit kurzen Schlägen und sagt es.
- **Rot** heißt: Die Linie führt über Land, Flach oder eine Sperrfläche. Sie wird trotzdem gerechnet, die Entscheidung bleibt bei euch.
- **Zurück:** Pfeile für Rückgängig und Wiederholen.
- **Unterwegs:** „Route ändern“ in „Fahrt“ nimmt den Rest der Route ab der eigenen Position. „Diese Route fahren“ übergibt ihn dem Plotter.

**Wetter auffrischen oder neuen Weg suchen?** Eure Linie ändert nur ihr. Wetter, Zeiten und Segel ändern sich von allein. Über dem Ergebnis steht immer, was für eine Linie es ist und wann das Wetter geholt wurde.

| | Linie | Zeiten, Segel, Ankunft |
|---|---|---|
| **Wetter auffrischen**, von selbst alle 5 min oder per Knopf | bleibt | neu, mit der Meldung „Neues Wetter: Ankunft 25 min später“ |
| **Neuen Weg suchen**, nur per Knopf | Vorschlag gestrichelt daneben, mit Vergleich | erst nach „Übernehmen“ |

„Durch unsere Punkte“ hält beim Suchen eure eigenen Punkte ein. „Unsere behalten“ verwirft den Vorschlag. Bekommt eine angepasste Linie ein anderes Ziel, bleibt sie erhalten, und der Weg dorthin kommt als Vorschlag. Ein Wetterweg, den ihr nicht angefasst habt, wird bei anderem Ziel oder anderer Abfahrt gleich neu gesucht.

**Sind wir im Plan?** Nach „Diese Route fahren“ steht oben in „Fahrt“ ein Satz: „12 min hinter Plan, Ankunft 18:42 statt 18:30“. Ein Tipp zeigt alle Abschnitte.

- **Plan** ist der Stand beim Ablegen. Er bleibt, auch wenn neues Wetter kommt oder ihr die Route unterwegs ändert. An Punkten, die dabei dazukommen, gibt es keine geplante Zeit. „Ab hier neu vergleichen“ nimmt den jetzigen Stand als neuen Plan.
- **Jetzt** ist für erledigte Abschnitte die Uhrzeit, zu der das Boot wirklich da war. Für den Rest rechnet der Router alle 2 min ab eurer Position mit dem neuesten Wetter. Dabei steht nur, was anders wird: andere Segel als geplant, Böen über eurer Windgrenze, Ankunft im Dunkeln.
- Unter 3 min Unterschied heißt „Im Plan“, genauer sind Vorhersage und Polare nicht.
- Der Fahrplan liegt auf dem Pi: Alle Geräte zeigen dasselbe, auch nach einem Neustart. Am Ziel oder mit „Route beenden“ kommt der Vergleich ins Logbuch.

**Durch den Nord-Ostsee-Kanal:** Von Cuxhaven nach Schilksee reicht „Von“ und „Nach“. Der Plan hat dann drei Teile: Elbe mit Wind und Tidenstrom, Kanal unter Motor, Kieler Förde mit dem Wetter zur Zeit der Ausfahrt. Rendsburg, die Gieselauschleuse und Brunsbüttel stehen als Ziele in der Liste.

- **Tempo** ist eure Motorfahrt, höchstens die erlaubten 12 km/h. Je Schleuse sind 45 min gesetzt; das ist eine Annahme, kein amtlicher Wert.
- **Tagfahrzeit:** Sportboote dürfen Kanal und Zufahrten nur zu festen Zeiten benutzen, im Dezember von 07:30 bis 17:00, im Juni von 03:30 bis 23:00 Uhr. Reicht es nicht mehr bis zum nächsten Liegeplatz, plant er dort die Nacht ein oder wartet vor der Schleuse.
- **In „Fahrt“** stehen im Kanal statt Wind und Kurs der Kilometer, der UKW-Kanal, der nächste Halt mit Uhrzeit und ob er vor Ende der Tagfahrzeit zu schaffen ist. Vor der Schleuse steht deren UKW-Kanal.
- **Nicht im Plan:** Sperrungen, Nebel (bei verminderter Sicht ist die Fahrt verboten) und wie lange ihr wirklich wartet. Fragt vor dem Ablegen bei Kiel-Kanal nach.

Tagfahrzeiten, Liegeplätze und Funk stammen aus dem [Merkblatt der GDWS](https://www.gdws.wsv.bund.de/SharedDocs/Downloads/DE/NOK_Befahrungsabgaben/Flyer/PDF_Merkbl_Spobo_dt.pdf), Stand April 2026.

**Wie wird die Fahrt?** Beim Ergebnis steht eine von fünf Stufen, dazu der Grund und die flachste Stelle. In „Schlag für Schlag“ hat jeder Abschnitt seine eigene Stufe und Tiefe.

| | Heißt |
|---|---|
| **Kaffeesegeln** | Der Becher bleibt stehen |
| **Angenehm** | Lebhaft, aber unter Deck geht noch alles |
| **Sportlich** | Festhalten, Ölzeug, kochen wird mühsam |
| **Ruppig** | Anstrengend, nur für eine eingespielte Crew |
| **No-Go** | Wind, Wellen oder Lage über euren Grenzen, Land oder zu wenig Wasser |

- **Was zählt:** das Größte aus Schaukeln, Lage und scheinbarem Wind. Ein Abschnitt ist so hart wie seine härteste Stelle, die Route so hart wie das, was zusammen mindestens 15 min dauert. Kürzere Spitzen stehen extra dabei, No-Go zählt immer. Der Überblick zeigt, wie lange welche Stufe dauert.
- **Schaukeln** hat SailSim für die Obrigado gerechnet, je nach Höhe, Länge und Richtung der Wellen.
- **Geringste Tiefe:** Karte plus Pegel zu der Stunde, in der ihr dort seid. Die Karte nennt Bereiche, etwa 2 bis 5 m; gerechnet wird mit 2 m. Der nächste Pegel zählt in der Nordsee bis 8 sm, in der Ostsee bis 30 sm Abstand, sonst gilt die Karte allein.
- **Farbe:** orange unter 1 m Wasser unter dem Kiel, rot unter 0,3 m. Beginnt der Bereich der Karte bei 2 m oder tiefer, heißt es dann „Tiefe nachsehen“, denn oft ist dort mehr Wasser. Darunter ist es No-Go.
- **Nicht dabei:** Brecher, Grundseen, Kreuzsee. Die Stufe ist eine Schätzung, kein Rat zum Auslaufen.

**Eigene Orte:** Auf der Karte lange drücken (Maus: rechte Taste): „Hier entlang“, „Hier starten“, „Hierhin“ oder „Ort merken“. Gemerkte Orte stehen auf der Karte und in „Von“ und „Nach“. Die Liste zum Umbenennen und Löschen liegt unter „Meine Routen“.

**Wetterseiten:** im „Überblick“. Ein Tipp zeigt die Seite. An Bord ruft der Pi sie dabei auf und hebt sie als Bild auf; danach ist sie auf jedem Gerät im Bordnetz auch ohne Internet da, mit ihrem Alter. „Alle für unterwegs holen“ macht das vor dem Ablegen in einem Zug. Es gibt je Seite nur das neueste Bild, und von allein ruft der Pi nichts ab.

- **Windy und Windfinder** gibt es nur live. Windy untersagt den Abruf durch Programme, erlaubt aber Bildschirmfotos; bei Windfinder ist das nicht geklärt. Am Handy ein Foto machen und mit „Bildschirmfoto ablegen“ für alle aufheben.
- **Eigene Seiten:** Name und Adresse (`https://`) eintragen, höchstens 30. Seiten hinter einer Anmeldung gehen nicht. Ob ein Anbieter den Abruf erlaubt, steht in seinen Nutzungsbedingungen.
- Auf der Homepage öffnen sich die Seiten im Browser, aufgehoben wird dort nichts.

**Aufs Handy:** Der Knopf oben rechts zeigt QR-Codes für die Crew: einen zum Router auf der Homepage, an Bord dazu einen zum Plotter im WLAN des Boots.

Oben rechts steht immer, wie alt Wetter, GPS und Karte sind. Antippen zeigt zu jeder Angabe Urheber, Weg, Alter und Grenzen. In „Fahrt“ geht das auch mit einem Tipp auf den Wert.

**Expertenmodus:** Schalter unten in „Planen“ und in „Boot“, je Gerät gemerkt. Er zeigt zusätzlich Zwischenpunkte für die Suche, alle Punkte der Route mit Koordinaten zum Eintippen, eigene Grenzen, Sperrflächen, Wetterebenen, Isochronen, alle Messwerte, Polare, GPX, vergangenes oder erfundenes Wetter und die ganze Einrichtung. Eigene Grenzen und Sperrflächen gelten auch ohne ihn weiter; dann steht es beim Ergebnis dabei.

**Vergangenes Wetter:** Im Expertenmodus lässt sich unter „Anderes Wetter“ ein Tag seit 1950 wählen, etwa „Heute vor einem Jahr“. Der Törn rechnet dann mit dem Wind und den Wellen von damals, ohne Strom. Ein gelbes Schild auf der Karte nennt den Tag, „Diese Route fahren“ ist so lange aus. Das braucht Internet.

**Wasserstand:** Im Überblick steht für Ablegen, Zwischenpunkte und Ankunft, um wie viel das Wasser dann höher oder niedriger steht als in der Seekarte, nach dem nächsten Pegel des BSH (höchstens 8 sm entfernt). Ab 20 cm darunter ist es rot. Antippen zeigt Kurve, Hoch- und Niedrigwasser und den Wortlaut der Vorhersage, „Alle Pegel“ die übrigen. Das kommt mit der Vorhersage und bleibt ohne Internet erhalten. Dänische Häfen fehlen dort.

**Abschnitt im SailSim:** Im Überblick steht unter „Schlag für Schlag“ zu jedem Abschnitt „Ansehen“. Kleine Pfeile zeigen dort auch, von wo Wind, Wellen und Strom das Boot treffen: Bug nach oben, Winkel vom Bug aus. Der [SailSim](https://flori0815.github.io/SailSim/) zeigt dann Wind, Wellen und Strom wie vorhergesagt und das Boot mit den geplanten Segeln, daneben Fahrt und Krängung aus Plan und Simulation. Von dort geht es zum nächsten Abschnitt oder in die Böe. An Bord läuft er ohne Internet: Er kommt mit dem Paket, nur die Segeltabellen der ORC holt der Pi beim ersten Mal selbst von der Quelle (Rechte unklar, darum nicht im Paket). Neue Fassungen des SailSim kommen spätestens nach einem Tag mit dem nächsten Update. Unter Motor zeigt er das Boot unter Segeln, einen Motor kennt er nicht.

## Daten verteilen

Der Pi reicht alle gültigen NMEA-Sätze der Instrumente unverändert weiter: per **TCP an Port 10110** (`obrigado.local:10110`), an bis zu 32 Programme zugleich. In OpenCPN heißt das Netzwerkverbindung, TCP, Eingang; AvNav und die üblichen Navi-Apps fragen nach Adresse und Port. Es geht nur in eine Richtung: Was ein Programm zurückschickt, verwirft der Pi, an die Instrumente kommt nichts. Senden mehrere Quellen dasselbe, gehen auch die doppelten Sätze hinaus. Abschalten: „Boot“, Expertenmodus, „Verteilen und aufzeichnen“.

## Aufzeichnen

Alle Sätze der Instrumente landen gepackt unter `nmea/` im Datenordner, jeder mit seiner Zeit als TAG-Block (`\c:<Millisekunden>*hh\$…`). Je Start und spätestens alle 6 h beginnt eine Datei. Zusammen belegen sie höchstens rund 2 GB, dann weicht die älteste. Geht der Strom aus, fehlt höchstens etwa die letzte halbe Minute. Unter „Verteilen und aufzeichnen“ lassen sie sich abspielen und laden.

Die Dateien enthalten eure Wege und eure MMSI. Sie bleiben auf dem Pi und gehen nicht in den Abgleich; nicht öffentlich weitergeben. Der Track für das Logbuch läuft davon unabhängig.

## Simulation

„Boot“, Expertenmodus, „Simulation“. Ein ausgedachtes Boot schickt NMEA-Sätze wie die Instrumente, der Plotter liest sie auf demselben Weg wie an Bord. Es fährt die aktive Route ab, auch eine, die ihr erst während der Simulation startet, und ohne Route eine Runde vor Kiel. Wind, Fahrt und Zeitraffer (5- und 20-fach) lassen sich auch währenddessen ändern. Im gelben Streifen oben gibt es dazu:

| Knopf | was passiert |
|---|---|
| Böe | 1 min lang anderthalbfacher Wind |
| Flach | 1 min lang 1,2 m Tiefe, also Tiefenalarm |
| Kollision | ein Schiff von Steuerbord vorn, Begegnung in 6 min |
| GPS weg | 40 s keine Position |

Solange die Simulation läuft, schweigen die echten Instrumente. Sie startet darum nur, wenn das Boot liegt und weder Ankerwache noch MOB an sind. Route, Track, Logbuch und Alarme der Übung verschwinden mit „Beenden“ oder einem Neustart; aufgezeichnet wird sie nicht. Gespeicherte Routen und Einstellungen sind die echten.

**Vorsicht mit anderen Geräten:** Programme am Verteiler bekommen die erfundenen Werte auch, das ist zum Testen so gewollt. Ihr RMC-Satz trägt die Kennung `S` für Simulator, darauf verlassen sollte man sich nicht: Ein Programm muss sie nicht anzeigen. Eine abgespielte Aufzeichnung geht ohne Kennung hinaus, mit ihren alten Zeiten.

Die Fahrt hängt nicht vom Wind ab, und das Boot fährt auch gegen den Wind. Wie es segelt, zeigt der SailSim.

## Planen mit Claude

In der Claude-App unter Code dieses Repo öffnen und schreiben, was ihr vorhabt. Claude lädt den gebauten Planer (`toern.mjs`, liegt neben der Homepage), rechnet selbst mit derselben Vorhersage und schickt einen Link, der den Vorschlag im Planer öffnet. Das läuft über das Abo, ohne Schlüssel. Die Anleitung für Claude steht in `.claude/skills/toern/SKILL.md`. Die Umgebung muss `flori0815.github.io` erlauben.

## Logbuch abgleichen

Das Logbuch liegt als private Ablage auf GitHub. Der Pi schreibt zuerst auf seine Karte und gleicht ab, sobald Internet da ist.

- **Pi:** Unter „Boot“ im Expertenmodus die SSH-Adresse des privaten Repos speichern, dann „Schlüssel aufs Handy“: Der QR-Code öffnet auf einem Handy im selben WLAN eine Seite (`/schluessel`), von der sich der Schlüssel kopieren und bei GitHub eintragen lässt. „Allow write access“ ankreuzen.
- **Homepage:** Unter „Boot“ im Expertenmodus einen „Fine-grained token“ eintragen, der nur dieses eine Repo lesen und schreiben darf (Contents). Er bleibt im Browser. Alle Seiten unter derselben Adresse `….github.io` teilen sich diesen Speicher, dort also keine fremden Seiten veröffentlichen.

Abgeglichen werden Einträge, gespeicherte Routen, eigene Orte und die Tracks der Tage mit mehr als 0,3 sm.

## Was sich von selbst erneuert

| | wann | ohne Internet |
|---|---|---|
| Programm | alle 30 min aus den Releases dieses Repos | bisherige Fassung |
| Vorhersage | alle 20 min von der Homepage | letzter Stand, zu Beginn der aus dem Paket |
| Logbuch | laufend | wartet auf dem Pi |
| Seekarten | alle 30 Tage | letzter Stand |
| Wetterseiten | nur beim Öffnen oder auf Knopfdruck | letztes Bild |

Ein Update prüft die Prüfsumme und danach, ob die neue Fassung antwortet. Sonst kommt die alte zurück. Unterwegs (über 1 kn, aktive Route oder Ankerwache) lädt der Pi die neue Fassung nur und spielt sie erst danach ein.

**Von Hand:** „Boot“, Expertenmodus, „Programm und Updates“. Dort lässt sich nach Updates suchen und eines sofort einspielen, und dort steht, was die installierten Fassungen gebracht haben. Der Server hat keine Rechte am Programm: Er schreibt `update-wunsch` in seinen Datenordner, darauf startet systemd das Update (`obrigado-update.path`). Ältere Installationen bekommen den Knopf mit dem ersten Suchlauf nach dem Update.

Das Änderungsprotokoll schreibt das Release selbst: die erste Zeile jedes Commits seit dem vorigen, hier und im SailSim (`tools/changelog.py`). Sie steht so an Bord, also verständlich schreiben.

## Annahmen und Grenzen

- Voreinstellung der Alarme, unter „Boot“ änderbar: Tiefe unter 2,5 m, Schiff näher als 0,3 sm innerhalb von 12 min, Wegpunkt erreicht bei 0,05 sm. Das sind Setzungen.
- Werte, die 10 s ausbleiben, verschwinden aus der Anzeige.
- „Polare“ ist die Fahrt aus der Simulation für den gemessenen Wind und die vorhergesagten Wellen. Bei Wellen von der Seite und von achtern bremst sie vermutlich zu wenig.
- Der Plotter sendet nichts an den Autopiloten und nichts an die Instrumente.
- Im Bordnetz gibt es keine Anmeldung: Wer im WLAN ist, kann alles bedienen, auch die Planungshilfe auf eure Rechnung.
- Ton kommt aus dem Gerät, das die Seite zeigt. Handys spielen ihn erst nach einer Berührung ab und nur bei eingeschaltetem Bildschirm.

## Aufbau

`bord/` ist der Server in Rust: NMEA 0183 und AIS lesen, verteilen und aufzeichnen, Lage und Alarme, Track, Karten, Logbuch, Update. `web/` ist die Oberfläche in TypeScript und dieselbe wie auf der Homepage; der Törnplaner rechnet mit `router/` im Browser.

```sh
cd web && npm run build && cd ../bord
cargo run -- serve --demo --web ../web/dist --port 8080
```

Prüfen: `cargo test` in `bord/`, danach `npm run smoke` in `web/`.
Dienste am Pi: `systemctl status obrigado`, `journalctl -u obrigado-update`.

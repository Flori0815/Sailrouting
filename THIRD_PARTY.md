# Fremde Daten und Programme

- **Karte und Tiefen:** [freenauticalchart.net](https://freenauticalchart.net/), Vektorkarten CC0, aus Daten des Bundesamts für Seeschifffahrt und Hydrographie (BSH). `data/chart.bin.gz` ist daraus gerechnet.
- **Strom:** Data provided by BSH, CC BY 4.0. Umgerechnet auf Stunden und gerundet.
- **Wind und Wellen:** Deutscher Wetterdienst (ICON-D2, ICON-EU, CWAM, EWAM, GWAM), CC BY 4.0. Umgerechnet auf ein regelmäßiges Gitter und gerundet.
- **Seewetterbericht und Warnungen:** Deutscher Wetterdienst, CC BY 4.0, im Wortlaut, nach Gebieten ausgewählt.
- **Karte außerhalb:** © OpenStreetMap-Mitwirkende, ODbL.
- **Fahrt des Boots:** `data/polar.json` aus [SailSim](https://github.com/Flori0815/SailSim).
- Router: serde, serde_json, wasm-bindgen (MIT oder Apache-2.0).
- Oberfläche: MapLibre GL JS (BSD-3-Clause), suncalc (BSD-2-Clause), Anthropic SDK (MIT), Texte unten.
- Bordserver: Rust-Bibliotheken laut `bord/Cargo.lock`, SQLite (gemeinfrei). Die Seekarten für die Fahrt ohne Internet lädt jeder Pi selbst von freenauticalchart.net (CC0).

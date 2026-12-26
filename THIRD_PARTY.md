# Fremde Daten und Programme

- **Karte und Tiefen:** [freenauticalchart.net](https://freenauticalchart.net/), Vektorkarten CC0, aus Daten des Bundesamts für Seeschifffahrt und Hydrographie (BSH). `data/chart.bin.gz` ist daraus gerechnet.
- **Strom:** Data provided by BSH, CC BY 4.0. Umgerechnet auf Stunden und gerundet.
- **Wind und Wellen:** Deutscher Wetterdienst (ICON-D2, ICON-EU, CWAM, EWAM, GWAM), CC BY 4.0. Umgerechnet auf ein regelmäßiges Gitter und gerundet.
- **Karte außerhalb:** © OpenStreetMap-Mitwirkende, ODbL.
- **Fahrt des Boots:** `data/polar.json` aus [SailSim](https://github.com/Flori0815/SailSim).
- Rust: serde, serde_json, wasm-bindgen (MIT oder Apache-2.0). Leaflet (BSD-2-Clause, unten).

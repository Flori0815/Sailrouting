# Fremde Daten und Programme

- **Karte und Tiefen:** [freenauticalchart.net](https://freenauticalchart.net/), Vektorkarten CC0, aus Daten des Bundesamts für Seeschifffahrt und Hydrographie (BSH). `data/chart.bin.gz` ist daraus gerechnet.
- **Strom:** Data provided by BSH, CC BY 4.0. Umgerechnet auf Stunden und gerundet.
- **Wasserstand:** Data provided by BSH, CC BY 4.0. Auf Kartennull und halbe Stunden umgerechnet, ohne Gewähr.
- **Wind und Wellen:** Deutscher Wetterdienst (ICON-D2, ICON-EU, CWAM, EWAM, GWAM), CC BY 4.0. Umgerechnet auf ein regelmäßiges Gitter und gerundet.
- **Seewetterbericht und Warnungen:** Deutscher Wetterdienst, CC BY 4.0, im Wortlaut, nach Gebieten ausgewählt.
- **Karte außerhalb:** © OpenStreetMap-Mitwirkende, ODbL.
- **Wetterseiten:** nur Adressen. Jeder Pi ruft sie selbst ab, wenn jemand an Bord sie öffnet; die Bilder bleiben auf dem Pi.
- **Fahrt des Boots:** `data/polar.json` aus [SailSim](https://github.com/Flori0815/SailSim).
- Router: serde, serde_json, wasm-bindgen (MIT oder Apache-2.0).
- Oberfläche: MapLibre GL JS (BSD-3-Clause), suncalc (BSD-2-Clause), QR Code Generator for JavaScript (MIT), Texte unten.
- Bordserver: Rust-Bibliotheken laut `bord/Cargo.lock`, SQLite (gemeinfrei). Die Seekarten für die Fahrt ohne Internet lädt jeder Pi selbst von freenauticalchart.net (CC0).

# QR Code Generator for JavaScript

Copyright (c) 2009 Kazuhiko Arase, http://www.d-project.com/

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import type { Pos } from "./types.ts";

/** Punkte im Fahrwasser vor dem Hafen, nicht am Liegeplatz */
export const HARBOURS: [string, [string, number, number][]][] = [
  ["Kieler Förde bis Flensburg", [["Kiel, Leuchtturm Friedrichsort", 54.391, 10.194], ["Schilksee", 54.425, 10.182], ["Eckernförde", 54.462, 9.86], ["Schleimünde", 54.67, 10.05], ["Gelting", 54.773, 9.9], ["Flensburg", 54.815, 9.46]]],
  ["Fehmarn und Lübecker Bucht", [["Heiligenhafen", 54.385, 11.0], ["Orth", 54.435, 11.055], ["Burgtiefe", 54.402, 11.2], ["Neustadt", 54.085, 10.83], ["Grömitz", 54.137, 10.97], ["Travemünde", 53.967, 10.895]]],
  ["Mecklenburg und Vorpommern", [["Wismar, Timmendorf", 53.99, 11.37], ["Kühlungsborn", 54.16, 11.77], ["Warnemünde", 54.19, 12.085], ["Barhöft", 54.442, 13.045], ["Stralsund", 54.325, 13.11], ["Hiddensee, Nord", 54.61, 13.13], ["Sassnitz", 54.505, 13.66]]],
  ["Dänemark, ohne Tiefenangaben", [["Marstal", 54.85, 10.54], ["Bagenkop", 54.75, 10.66], ["Gedser", 54.56, 11.92], ["Klintholm", 54.95, 12.47], ["Rønne, Bornholm", 55.1, 14.68]]],
  ["Elbe und Deutsche Bucht", [["Cuxhaven", 53.878, 8.715], ["Büsum", 54.115, 8.85], ["Helgoland", 54.17, 7.905], ["Hooksiel", 53.65, 8.09], ["Wangerooge, Harle", 53.81, 7.83], ["Norderney, Riffgat", 53.7, 7.13], ["Borkum", 53.57, 6.77], ["Hörnum, Sylt", 54.755, 8.31], ["List, Sylt", 55.02, 8.45]]],
  ["Nord-Ostsee-Kanal", [["Brunsbüttel, Kanal", 53.89541, 9.14799], ["Gieselauschleuse", 54.17227, 9.44145], ["Rendsburg, Obereidersee", 54.31432, 9.71287]]],
];

export const nameOf = (p: Pos): string | undefined =>
  HARBOURS.flatMap(([, h]) => h).find(([, lat, lon]) => Math.abs(lat - p.lat) < 1e-6 && Math.abs(lon - p.lon) < 1e-6)?.[0];

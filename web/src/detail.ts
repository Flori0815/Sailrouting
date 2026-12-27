/** Feine Raster für kleine Gebiete, etwa die Elbe: nur laden, wenn der Weg oder der Kartenausschnitt dort liegt */
import type { Grid } from "./types.ts";

/** Grad um den Weg herum, in denen die Suche noch ausholt */
const ROOM = 0.1;

/** `places`: Breite und Länge im Wechsel. `least`: so viele Orte müssen im Gebiet liegen, 0: der umschließende Kasten genügt */
export function needed(grids: Record<string, Grid>, places: ArrayLike<number>, least = 0): string[] {
  const at = Array.from({ length: places.length / 2 }, (_, i) => ({ lat: places[2 * i], lon: places[2 * i + 1] }));
  const [lat, lon] = [at.map((p) => p.lat), at.map((p) => p.lon)];
  const [south, north, west, east] = [Math.min(...lat) - ROOM, Math.max(...lat) + ROOM, Math.min(...lon) - ROOM, Math.max(...lon) + ROOM];
  return Object.entries(grids)
    .filter(([, g]) => {
      if (!g.detail) return false;
      const [right, top] = [g.west + g.dlon * (g.cols - 1), g.south + g.dlat * (g.rows - 1)];
      if (least) return at.filter((p) => p.lat >= g.south && p.lat <= top && p.lon >= g.west && p.lon <= right).length >= least;
      return south <= top && north >= g.south && west <= right && east >= g.west;
    })
    .map(([name]) => name);
}

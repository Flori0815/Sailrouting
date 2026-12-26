import L from "leaflet";

export type Kind = "wind" | "current" | "waves";
type Ask = (places: Float64Array, time: number) => Promise<Float32Array>;

const RAD = Math.PI / 180;
const INK = { wind: "#0e3d7e", current: "#00695a", waves: "#5a3a9e" };

/** Pfeile und Fiedern für Wind, Strom oder Wellen, auf einem festen Raster des Bildschirms */
export class Glyphs extends L.Layer {
  private canvas = L.DomUtil.create("canvas", "glyphs");
  private kind: Kind | null = null;
  private time = 0;
  private run = 0;
  private ask: Ask;
  private sheet?: L.Map;

  constructor(ask: Ask) {
    super();
    this.ask = ask;
  }

  onAdd(map: L.Map): this {
    this.sheet = map;
    map.getPane("overlayPane")!.appendChild(this.canvas);
    this.canvas.style.position = "absolute";
    this.canvas.style.pointerEvents = "none";
    map.on("moveend zoomend resize", this.draw, this);
    map.on("zoomstart", this.clear, this);
    return this;
  }

  show(kind: Kind | null, time: number) {
    if (kind === this.kind && time === this.time) return;
    this.kind = kind;
    this.time = time;
    void this.draw();
  }

  private clear() {
    this.run++;
    this.canvas.width = 0;
  }

  private async draw() {
    const run = ++this.run;
    const { kind, sheet: map } = this;
    if (!map) return;
    if (!kind) return this.clear();
    const size = map.getSize();
    const step = size.x < 600 ? 52 : 64;
    const spots: L.Point[] = [];
    // An der Karte verankert, damit die Pfeile beim Schieben an ihrem Ort bleiben
    const origin = map.project(map.getBounds().getNorthWest());
    for (let y = step - (((origin.y % step) + step) % step); y < size.y; y += step) {
      for (let x = step - (((origin.x % step) + step) % step); x < size.x; x += step) spots.push(L.point(x, y));
    }
    const places = new Float64Array(spots.flatMap((p) => ((q) => [q.lat, q.lng])(map.containerPointToLatLng(p))));
    const values = await this.ask(places, this.time);
    if (run !== this.run) return;
    const scale = window.devicePixelRatio || 1;
    this.canvas.width = size.x * scale;
    this.canvas.height = size.y * scale;
    this.canvas.style.width = `${size.x}px`;
    L.DomUtil.setPosition(this.canvas, map.containerPointToLayerPoint([0, 0]));
    const g = this.canvas.getContext("2d")!;
    g.scale(scale, scale);
    spots.forEach((p, i) => {
      const v = values.subarray(9 * i, 9 * i + 9);
      if (Number.isNaN(v[0]) || (kind !== "wind" && !v[8])) return;
      g.save();
      g.translate(p.x, p.y);
      if (kind === "wind") barb(g, Math.hypot(v[0], v[1]), Math.atan2(v[1], v[0]) + Math.PI);
      else if (kind === "current") arrow(g, INK.current, Math.hypot(v[3], v[4]), Math.atan2(v[4], v[3]), 13, (s) => (s < 0.15 ? "" : s.toFixed(1).replace(".", ",")));
      else arrow(g, INK.waves, v[5], v[7] * RAD + Math.PI, 11, (s) => (s < 0.1 ? "" : s.toFixed(1).replace(".", ",")));
      g.restore();
    });
  }
}

/** Zweimal zeichnen: erst weiß und breit, damit es auf jeder Karte lesbar bleibt */
function twice(g: CanvasRenderingContext2D, color: string, draw: () => void) {
  for (const [style, width] of [["#ffffffd9", 4.5], [color, 1.7]] as const) {
    g.strokeStyle = g.fillStyle = style;
    g.lineWidth = width;
    draw();
  }
}

/** Windfieder: kurz 5 kn, lang 10 kn, Dreieck 50 kn; der Schaft zeigt dorthin, woher der Wind kommt */
function barb(g: CanvasRenderingContext2D, knots: number, from: number) {
  let left = 5 * Math.round(knots / 5);
  twice(g, INK.wind, () => {
    g.beginPath();
    if (left === 0) {
      g.arc(0, 0, 4, 0, 7);
      g.stroke();
    }
  });
  if (left === 0) return;
  g.rotate(from);
  const total = left;
  twice(g, INK.wind, () => {
    left = total;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, -26);
    let y = -26;
    for (; left >= 50; left -= 50, y += 8) {
      g.moveTo(0, y);
      g.lineTo(10, y + 3);
      g.lineTo(0, y + 6);
    }
    for (; left >= 10; left -= 10, y += 4.5) {
      g.moveTo(0, y);
      g.lineTo(10, y - 4);
    }
    if (left >= 5) {
      if (y === -26) y += 4.5;
      g.moveTo(0, y);
      g.lineTo(5.5, y - 2.2);
    }
    g.stroke();
  });
}

function arrow(g: CanvasRenderingContext2D, color: string, value: number, to: number, perUnit: number, label: (v: number) => string) {
  const text = label(value);
  if (!text) return;
  const long = Math.min(30, 9 + perUnit * value);
  g.save();
  g.rotate(to);
  twice(g, color, () => {
    g.beginPath();
    g.moveTo(0, long / 2);
    g.lineTo(0, -long / 2);
    g.moveTo(-4, -long / 2 + 5);
    g.lineTo(0, -long / 2);
    g.lineTo(4, -long / 2 + 5);
    g.stroke();
  });
  g.restore();
  g.font = "11px system-ui, sans-serif";
  g.textBaseline = "middle";
  g.lineWidth = 3;
  g.strokeStyle = "#ffffffd9";
  const x = 6 + (Math.abs(Math.sin(to)) * long) / 2;
  g.strokeText(text, x, 0);
  g.fillStyle = color;
  g.fillText(text, x, 0);
}

import { AttributionControl, Map as Chart, Marker, NavigationControl, ScaleControl, setWorkerUrl, type FilterSpecification, type GeoJSONSource, type LayerSpecification, type LngLatBoundsLike, type StyleSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Pos } from "./types.ts";

setWorkerUrl(workerUrl);

export type Feature = GeoJSON.Feature;
export const spot = (p: Pos): [number, number] => [p.lon, p.lat];
export const line = (points: Pos[], properties = {}): Feature => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates: points.map(spot) } });
export const dot = (p: Pos, properties = {}): Feature => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: spot(p) } });
export const area = (points: Pos[], properties = {}): Feature => ({ type: "Feature", properties, geometry: { type: "Polygon", coordinates: [[...points, points[0]].map(spot)] } });
/** Kreis in m */
export const circle = (p: Pos, radius: number): Feature =>
  area(Array.from({ length: 48 }, (_, i) => ((a) => ({ lat: p.lat + ((radius / 1852) * Math.cos(a)) / 60, lon: p.lon + ((radius / 1852) * Math.sin(a)) / 60 / Math.cos((p.lat * Math.PI) / 180) }))((i * Math.PI) / 24)));

const SHAPES = ["library", "rings", "past", "voyage", "offer", "zones", "steer", "anchor", "vectors", "ships", "knots"] as const;
export type Shape = (typeof SHAPES)[number];

const is = (kind: string): FilterSpecification => ["==", ["get", "kind"], kind];
const LAYERS: LayerSpecification[] = [
  { id: "library-case", source: "library", type: "line", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#fff", "line-width": ["match", ["get", "kind"], "picked", 9, 5], "line-opacity": 0.85 } },
  { id: "library", source: "library", type: "line", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#1757ac", "line-width": ["match", ["get", "kind"], "picked", 5, 2.5], "line-opacity": ["match", ["get", "kind"], "picked", 1, 0.6] } },
  { id: "rings", source: "rings", type: "line", paint: { "line-color": "#6a4ce2", "line-width": 1.2, "line-opacity": 0.65 } },
  { id: "past", source: "past", type: "line", layout: { "line-join": "round" }, paint: { "line-color": "#c2185b", "line-width": 2.2, "line-opacity": 0.8 } },
  { id: "voyage-case", source: "voyage", type: "line", filter: is("leg"), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#fff", "line-width": 8, "line-opacity": 0.9 } },
  { id: "voyage", source: "voyage", type: "line", filter: is("leg"), layout: { "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 4.5 } },
  { id: "voyage-nodes", source: "voyage", type: "circle", filter: is("node"), paint: { "circle-radius": 3.5, "circle-color": "#fff", "circle-stroke-color": "#16212e", "circle-stroke-width": 1.5 } },
  { id: "voyage-bad", source: "voyage", type: "line", filter: is("bad"), layout: { "line-cap": "round" }, paint: { "line-color": "#d00000", "line-width": 9, "line-opacity": 0.75 } },
  { id: "offer-case", source: "offer", type: "line", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#fff", "line-width": 7, "line-opacity": 0.85 } },
  { id: "offer", source: "offer", type: "line", layout: { "line-join": "round" }, paint: { "line-color": "#6a4ce2", "line-width": 4, "line-dasharray": [2, 1.4] } },
  { id: "zones-fill", source: "zones", type: "fill", filter: is("zone"), paint: { "fill-color": "#a01c1c", "fill-opacity": 0.15 } },
  { id: "zones", source: "zones", type: "line", paint: { "line-color": "#a01c1c", "line-width": 2 } },
  { id: "zones-nodes", source: "zones", type: "circle", filter: is("corner"), paint: { "circle-radius": 5, "circle-color": "#a01c1c" } },
  { id: "steer-case", source: "steer", type: "line", paint: { "line-color": "#fff", "line-width": 7, "line-opacity": 0.8 } },
  { id: "steer", source: "steer", type: "line", paint: { "line-color": ["match", ["get", "kind"], "now", "#c2185b", "mob", "#d00000", "#5b3fd0"], "line-width": 3.5 } },
  { id: "anchor-fill", source: "anchor", type: "fill", paint: { "fill-color": "#1757ac", "fill-opacity": 0.12 } },
  { id: "anchor", source: "anchor", type: "line", paint: { "line-color": "#1757ac", "line-width": 2 } },
  { id: "vectors", source: "vectors", type: "line", paint: { "line-color": ["get", "color"], "line-width": 2 } },
  {
    id: "ships",
    source: "ships",
    type: "symbol",
    layout: { "icon-image": ["get", "icon"], "icon-rotate": ["get", "turn"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true },
  },
  { id: "knots-line", source: "knots", type: "line", filter: is("rubber"), layout: { "line-join": "round" }, paint: { "line-color": "#16212e", "line-width": 2.5, "line-dasharray": [2, 1.5] } },
  { id: "knots-grip", source: "knots", type: "circle", filter: is("grip"), paint: { "circle-radius": 5, "circle-color": "#fff", "circle-opacity": 0.75, "circle-stroke-color": "#1757ac", "circle-stroke-width": 1.5, "circle-stroke-opacity": 0.75 } },
  { id: "knots", source: "knots", type: "circle", filter: ["in", ["get", "kind"], ["literal", ["knot", "mine", "picked"]]], paint: { "circle-radius": ["match", ["get", "kind"], "knot", 7, "mine", 9, 13], "circle-color": ["match", ["get", "kind"], "knot", "#fff", "mine", "#1757ac", "#f2b632"], "circle-stroke-color": ["match", ["get", "kind"], "knot", "#1757ac", "mine", "#fff", "#16212e"], "circle-stroke-width": 2.5 } },
];

export interface ChartSource {
  id: string;
  tiles: string;
  bounds: [number, number, number, number];
  min: number;
  max: number;
}
const CREDIT = '<a href="https://freenauticalchart.net/" target="_blank" rel="noopener">freenauticalchart.net</a> (BSH), nicht zur Navigation';
export const ONLINE: ChartSource[] = [
  { id: "fnc-nl", tiles: "https://freenauticalchart.net/fnc-nl/{z}/{x}/{y}.png", bounds: [3, 51.2, 7.3, 53.8], min: 8, max: 16 },
  { id: "fnc-de", tiles: "https://freenauticalchart.net/fnc-de/{z}/{x}/{y}.png", bounds: [3.3, 53, 14.4, 56], min: 8, max: 16 },
];
const OSM = "osm";

export class Sheet {
  readonly map: Chart;
  private shapes: Partial<Record<Shape, Feature[]>> = {};
  private charts: string[] = [];
  private night = false;
  private open = false;

  constructor(box: HTMLElement, bounds: LngLatBoundsLike) {
    const style: StyleSpecification = {
      version: 8,
      sources: {
        [OSM]: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' },
        ...Object.fromEntries(SHAPES.map((s) => [s, { type: "geojson" as const, data: { type: "FeatureCollection" as const, features: [] } }])),
      },
      layers: [{ id: "sea", type: "background", paint: { "background-color": "#dfe7ee" } }, { id: OSM, type: "raster", source: OSM, paint: { "raster-opacity": 0.55 } }, ...LAYERS],
    };
    this.map = new Chart({ container: box, style, bounds, fitBoundsOptions: { padding: 40, maxZoom: 13 }, minZoom: 5, maxZoom: 18, maxBounds: [[-3, 49], [21, 61]], maxPitch: 0, dragRotate: false, attributionControl: false, fadeDuration: 0 });
    // Ohne Internet fehlen Kacheln, das ist an Bord der Normalfall
    this.map.on("error", ({ error }) => !String(error.message).includes("Failed to fetch") && console.error(error));
    this.map.touchZoomRotate.disableRotation();
    this.map.keyboard.disableRotation();
    this.map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    this.map.addControl(new ScaleControl({ unit: "nautical" }), "top-right");
    this.map.addControl(new AttributionControl({ compact: false }), "bottom-right");
    this.map.once("style.load", () => {
      this.open = true;
      for (const [name, color] of Object.entries({ ship: "#1b7a3d", danger: "#d00000", mark: "#8a4b00" })) this.map.addImage(name, icon(name, color), { pixelRatio: 2 });
      this.useCharts(this.wanted);
      this.dim(this.night);
      for (const s of SHAPES) if (this.shapes[s]) this.set(s, this.shapes[s]);
    });
  }

  private wanted: ChartSource[] = [];
  useCharts(list: ChartSource[]) {
    this.wanted = list;
    if (!this.open) return;
    for (const id of this.charts) {
      this.map.removeLayer(id);
      this.map.removeSource(id);
    }
    this.charts = list.map((c) => c.id);
    for (const c of list) {
      this.map.addSource(c.id, { type: "raster", tiles: [new URL(c.tiles, location.href).href.replace(/%7B/g, "{").replace(/%7D/g, "}")], tileSize: 256, bounds: c.bounds, minzoom: c.min, maxzoom: c.max, attribution: CREDIT });
      this.map.addLayer({ id: c.id, type: "raster", source: c.id }, "library-case");
    }
    this.dim(this.night);
  }

  /** Nachts dunkelt die Grafikkarte die Seekarte ab */
  dim(night: boolean) {
    this.night = night;
    if (!this.open) return;
    for (const id of [OSM, ...this.charts]) {
      this.map.setPaintProperty(id, "raster-brightness-max", night ? 0.3 : 1);
      this.map.setPaintProperty(id, "raster-saturation", night ? -0.35 : 0);
    }
    this.map.setPaintProperty("sea", "background-color", night ? "#0b1218" : "#dfe7ee");
  }

  set(shape: Shape, features: Feature[]) {
    this.shapes[shape] = features;
    if (this.open) (this.map.getSource(shape) as GeoJSONSource).setData({ type: "FeatureCollection", features });
  }

  fit(points: Pos[], padding = 50) {
    if (!points.length) return;
    const [lat, lon] = [points.map((p) => p.lat), points.map((p) => p.lon)];
    this.map.fitBounds([[Math.min(...lon), Math.min(...lat)], [Math.max(...lon), Math.max(...lat)]], { padding, maxZoom: 13, bearing: 0, duration: 400 });
  }
}

export function marker(html: string, options: ConstructorParameters<typeof Marker>[0] = {}): Marker {
  const element = document.createElement("div");
  element.innerHTML = html;
  return new Marker({ element, ...options });
}

function icon(name: string, color: string): ImageData {
  const c = document.createElement("canvas");
  c.width = c.height = 48;
  const g = c.getContext("2d")!;
  g.translate(24, 24);
  g.beginPath();
  if (name === "mark") {
    g.moveTo(0, -14);
    g.lineTo(14, 0);
    g.lineTo(0, 14);
    g.lineTo(-14, 0);
  } else {
    g.moveTo(0, -20);
    g.lineTo(11, 16);
    g.lineTo(-11, 16);
  }
  g.closePath();
  g.fillStyle = `${color}40`;
  g.fill();
  g.lineJoin = "round";
  g.strokeStyle = "#fff";
  g.lineWidth = 8;
  g.stroke();
  g.strokeStyle = color;
  g.lineWidth = 4;
  g.stroke();
  return g.getImageData(0, 0, 48, 48);
}

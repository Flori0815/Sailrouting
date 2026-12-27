/** Linie auf der Karte mit Finger oder Maus ändern: Punkt ziehen, Linie ziehen, antippen */
import type { MapMouseEvent, MapTouchEvent } from "maplibre-gl";
import { dense } from "./canal.ts";
import { hit, insert, type Knot } from "./course.ts";
import { dot, line, spot, type Feature, type Sheet } from "./map.ts";
import type { Pos } from "./types.ts";

export interface Shaping {
  points: () => Knot[];
  /** Während des Ziehens, `null` beim Abbruch */
  preview: (points: Knot[] | null) => void;
  commit: (points: Knot[]) => void;
  /** Neben die Linie getippt */
  miss: (p: Pos) => void;
  /** Punkt angetippt */
  select: (i: number) => void;
}
/** So weit neben Punkt oder Linie zählt es noch, in Bildpunkten */
const FINGER = 26;
const MOUSE = 12;
/** Kürzer bewegt heißt angetippt */
const STILL = 6;
/** Griff in der Mitte einer Strecke, wenn sie auf dem Schirm so lang ist */
const ROOM = 90;

export function startShaping(sheet: Sheet, host: Shaping) {
  const { map } = sheet;
  let on = false;
  let moving: Knot[] | null = null;
  let picked = -1;
  let held = false;
  let stop = () => {};
  let abort = () => {};
  let touched = 0;

  const middle = (a: Pos, b: Pos): Pos => {
    const [p, q] = [map.project(spot(a)), map.project(spot(b))];
    const { lat, lng } = map.unproject([(p.x + q.x) / 2, (p.y + q.y) / 2]);
    return { lat, lon: lng };
  };
  function draw() {
    if (!on) return sheet.set("knots", []);
    const points = moving ?? host.points();
    const at = points.map((p) => map.project(spot(p)));
    const features: Feature[] = moving ? [line(dense(points), { kind: "rubber" })] : [];
    if (!moving) at.slice(1).forEach((q, i) => Math.hypot(q.x - at[i].x, q.y - at[i].y) > ROOM && features.push(dot(middle(points[i], points[i + 1]), { kind: "grip" })));
    // Start und Ziel haben ihre eigenen Nadeln
    points.forEach((p, i) => i && i < points.length - 1 && features.push(dot(p, { kind: i === picked ? "picked" : p.mine ? "mine" : "knot" })));
    sheet.set("knots", features);
  }

  function grab(e: MapMouseEvent | MapTouchEvent, reach: number) {
    if (!on) return;
    stop();
    const points = host.points();
    const what = hit(points.map((p) => map.project(spot(p))), e.point, reach);
    // Start und Ziel lassen sich an ihren Nadeln ziehen
    if (!what || ("knot" in what && (what.knot === 0 || what.knot === points.length - 1))) return;
    e.preventDefault();
    const from = e.point;
    const box = map.getCanvas().getBoundingClientRect();
    const i = "knot" in what ? what.knot : what.edge + 1;
    const old = "knot" in what ? points[i] : null;
    const base = old ? points : insert(points, i - 1, { lat: e.lngLat.lat, lon: e.lngLat.lng, mine: true });
    // Beim Anfassen neben dem Punkt springt er nicht unter den Finger
    const grip = old ? map.project(spot(old)) : from;
    const place = (x: number, y: number) => {
      const { lat, lng } = map.unproject([grip.x + x - box.left - from.x, grip.y + y - box.top - from.y]);
      return base.with(i, { ...base[i], lat, lon: lng, mine: true });
    };
    held = true;
    let id: number | null = null;
    const move = (p: PointerEvent) => {
      id ??= p.pointerId;
      if (p.pointerId !== id) return;
      if (!moving && Math.hypot(p.clientX - box.left - from.x, p.clientY - box.top - from.y) < STILL) return;
      moving = place(p.clientX, p.clientY);
      picked = i;
      draw();
      host.preview(moving);
    };
    const done = (p: PointerEvent) => {
      if (id !== null && p.pointerId !== id) return;
      const next = moving ? place(p.clientX, p.clientY) : null;
      stop();
      if (next) host.commit(next);
      else {
        if (!old) host.commit(base);
        picked = i;
        host.select(i);
      }
      draw();
    };
    const cancel = () => {
      const was = moving;
      stop();
      if (was) host.preview(null);
      draw();
    };
    const key = (k: KeyboardEvent) => k.key === "Escape" && cancel();
    addEventListener("pointermove", move);
    addEventListener("pointerup", done);
    addEventListener("pointercancel", cancel);
    addEventListener("keydown", key);
    abort = cancel;
    stop = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", done);
      removeEventListener("pointercancel", cancel);
      removeEventListener("keydown", key);
      moving = null;
      held = false;
      picked = -1;
      abort = stop = () => {};
    };
  }

  map.on("touchstart", (e) => {
    touched = performance.now();
    // Der zweite Finger zoomt, dann war das Ziehen nicht gemeint
    if (e.points.length > 1) return abort();
    grab(e, FINGER);
  });
  // Browser schicken nach einem Tippen noch einmal Mausereignisse
  map.on("mousedown", (e) => e.originalEvent.button === 0 && performance.now() - touched > 800 && grab(e, MOUSE));
  map.on("zoomend", draw);
  map.on("click", (e) => {
    if (!on || hit(host.points().map((p) => map.project(spot(p))), e.point, performance.now() - touched < 800 ? FINGER : MOUSE)) return;
    host.miss({ lat: e.lngLat.lat, lon: e.lngLat.lng });
  });
  // Unter dem Finger liegt ein Punkt: Das ist kein Blättern der Seite
  map.getCanvasContainer().addEventListener("touchmove", (e) => held && e.cancelable && e.preventDefault(), { passive: false });
  map.on("mousemove", (e) => {
    if (!on || moving) return;
    map.getCanvas().style.cursor = hit(host.points().map((p) => map.project(spot(p))), e.point, MOUSE) ? "grab" : "";
  });

  return {
    draw,
    get on() {
      return on;
    },
    /** Punkt oder Linie gerade unter dem Finger */
    get held() {
      return held;
    },
    pick(i: number) {
      picked = i;
      draw();
    },
    toggle(next: boolean) {
      if (next === on) return;
      abort();
      on = next;
      // Zwei schnelle Tipps sind hier zwei Punkte
      if (on) map.doubleClickZoom.disable();
      else map.doubleClickZoom.enable();
      picked = -1;
      map.getCanvas().style.cursor = "";
      draw();
    },
  };
}

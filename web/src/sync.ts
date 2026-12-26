/**
 * Ablage für Routen und Logbuch. An Bord führt sie der Server und gleicht per git ab, die Homepage
 * spricht mit demselben privaten Repo über die Schnittstelle von GitHub. Ohne Zugang bleibt nur der
 * Speicher des Browsers, dort gibt es kein Logbuch.
 */
import type { Course } from "./course.ts";
import type { Pos } from "./types.ts";

export interface Entry {
  id: string;
  ts: string;
  type: string;
  text: string;
  source?: string;
  nav?: { lat: number; lon: number; sog?: number; cog?: number; tws?: number; twd?: number; depth?: number; log?: number };
}
export interface Draft {
  type: string;
  text: string;
  template_id?: string;
  fields?: Record<string, string>;
}
export interface SavedRoute {
  id: string;
  name: string;
  points: Pos[];
  /** Eigene Linie der Crew, wenn sie den Wetterweg geändert hat */
  course?: Course | null;
  /** Verlauf für die Übersicht, sm, und Zeiten in s seit 1970; fehlt bei Routen von früher */
  shape?: Pos[];
  distance?: number;
  saved?: number;
  used?: number;
  /** So oft an den Plotter gegeben */
  trips?: number;
  zones: Pos[][];
}
/** Benannter Wegpunkt der Crew */
export interface Place extends Pos {
  id: string;
  name: string;
}
export interface Ask {
  key: string;
  label: string;
  choices?: string[];
  number?: boolean;
  text?: boolean;
}
export interface Template {
  id: string;
  label: string;
  type: string;
  text: string;
  ask?: Ask[];
}
export interface Store {
  hasLog: boolean;
  days(): Promise<string[]>;
  day(day: string): Promise<Entry[]>;
  add(d: Draft): Promise<void>;
  /** `text` leer: löschen */
  change(e: Entry, text: string | null): Promise<void>;
  templates(): Promise<{ groups: { name: string; items: Template[] }[] }>;
  track(day: string): Promise<Pos[]>;
  routes(): Promise<SavedRoute[]>;
  putRoute(r: SavedRoute): Promise<void>;
  dropRoute(id: string): Promise<void>;
  places(): Promise<Place[]>;
  putPlace(p: Place): Promise<void>;
  dropPlace(id: string): Promise<void>;
}

export const newId = () => crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, "0");

async function json<T>(url: string, options: RequestInit = {}): Promise<T> {
  const r = await fetch(url, options).catch(() => {
    throw new Error("Keine Verbindung");
  });
  const text = await r.text();
  if (!r.ok) {
    let why = `${r.status}`;
    try {
      const e = JSON.parse(text);
      why = e.error ?? e.message ?? why;
    } catch {
      // Kein JSON: Dann reicht die Nummer
    }
    throw new Error(why);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}
export const api = <T>(path: string, method = "GET", body?: unknown) => json<T>(`api/${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });

export class BoardStore implements Store {
  hasLog = true;
  days = () => api<string[]>("log");
  day = (d: string) => api<Entry[]>(`log/${d}`);
  add = async (d: Draft) => void (await api("log", "POST", d));
  change = (e: Entry, text: string | null) => api<void>(`log/${e.ts.slice(0, 10)}/${e.id}`, text === null ? "DELETE" : "PUT", text === null ? undefined : { text });
  templates = () => api<Awaited<ReturnType<Store["templates"]>>>("templates");
  async track(day: string) {
    const from = Date.parse(`${day}T00:00:00Z`) / 1000;
    return (await api<{ points: Pos[] }>(`track?from=${from}&to=${from + 86_400}`)).points;
  }
  routes = () => api<SavedRoute[]>("routes");
  putRoute = (r: SavedRoute) => api<void>(`routes/${r.id}`, "PUT", r);
  dropRoute = (id: string) => api<void>(`routes/${id}`, "DELETE");
  places = () => api<Place[]>("places");
  putPlace = (p: Place) => api<void>(`places/${p.id}`, "PUT", p);
  dropPlace = (id: string) => api<void>(`places/${id}`, "DELETE");
}

const LOCAL = "sailrouting-routes";
const PLACES = "sailrouting-orte";
export class LocalStore implements Store {
  hasLog = false;
  days = async () => [];
  day = async () => [];
  add = async () => {};
  change = async () => {};
  templates = async () => ({ groups: [] });
  track = async () => [];
  routes = async (): Promise<SavedRoute[]> => JSON.parse(localStorage.getItem(LOCAL) ?? "[]");
  private keep = (list: SavedRoute[]) => localStorage.setItem(LOCAL, JSON.stringify(list));
  putRoute = async (r: SavedRoute) => this.keep([...(await this.routes()).filter((o) => o.id !== r.id), r]);
  dropRoute = async (id: string) => this.keep((await this.routes()).filter((o) => o.id !== id));
  places = async (): Promise<Place[]> => JSON.parse(localStorage.getItem(PLACES) ?? "[]");
  private hold = (list: Place[]) => localStorage.setItem(PLACES, JSON.stringify(list.sort((a, b) => a.name.localeCompare(b.name, "de"))));
  putPlace = async (p: Place) => this.hold([...(await this.places()).filter((o) => o.id !== p.id), p]);
  dropPlace = async (id: string) => this.hold((await this.places()).filter((o) => o.id !== id));
}

export interface Access {
  repo: string;
  token: string;
}
const encode = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

export class GithubStore implements Store {
  hasLog = true;
  private files: Promise<Map<string, string>> | null = null;
  private seen = new Map<string, unknown>();

  constructor(private access: Access) {}

  private call<T>(path: string, options: RequestInit = {}, accept = "application/vnd.github+json") {
    return json<T>(`https://api.github.com/repos/${this.access.repo}/${path}`, { ...options, cache: "no-store", headers: { accept, authorization: `Bearer ${this.access.token}` } });
  }

  /** Pfad -> sha */
  private list(): Promise<Map<string, string>> {
    this.files ??= this.call<{ tree: { path: string; sha: string; type: string }[] }>("git/trees/main?recursive=1").then((t) => new Map(t.tree.filter((f) => f.type === "blob").map((f) => [f.path, f.sha])));
    this.files.catch(() => (this.files = null));
    return this.files;
  }

  /** Derselbe sha heißt derselbe Inhalt, also nur einmal laden */
  private async read<T>(path: string): Promise<T> {
    const sha = (await this.list()).get(path);
    if (!sha) throw new Error(`${path} fehlt`);
    if (!this.seen.has(sha)) {
      const { content } = await this.call<{ content: string }>(`git/blobs/${sha}`);
      const text = new TextDecoder().decode(Uint8Array.from(atob(content.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
      this.seen.set(sha, path.endsWith(".json") ? JSON.parse(text) : text);
    }
    return this.seen.get(sha) as T;
  }

  private async write(path: string, value: unknown | null) {
    const sha = (await this.list()).get(path);
    if (value === null && !sha) return;
    const body = { message: "Logbuch von der Homepage", branch: "main", sha, ...(value === null ? {} : { content: encode(JSON.stringify(value, null, 1)) }) };
    try {
      await this.call(`contents/${path}`, { method: value === null ? "DELETE" : "PUT", body: JSON.stringify(body) });
    } finally {
      this.files = null;
    }
  }

  private under = async (folder: string) => [...(await this.list()).keys()].filter((p) => p.startsWith(folder) && p.endsWith(".json"));
  refresh = () => (this.files = null);
  check = () => this.list();

  days = async () => [...new Set((await this.under("entries/")).map((p) => p.split("/")[1]))].sort().reverse();
  day = async (d: string) => (await Promise.all((await this.under(`entries/${d}/`)).map((p) => this.read<Entry>(p)))).sort((a, b) => a.ts.localeCompare(b.ts));
  private path = (e: Entry) => `entries/${e.ts.slice(0, 10)}/${e.ts.slice(11, 19).replaceAll(":", "")}_${e.id}.json`;
  async add(d: Draft) {
    const ts = `${new Date().toISOString().slice(0, 19)}Z`;
    const e = { id: newId(), ts, type: d.type, text: d.text, source: d.template_id ? "template" : "manual", template_id: d.template_id ?? null, fields: d.fields ?? null, created: ts, device: "homepage" };
    await this.write(this.path(e), e);
  }
  change = (e: Entry, text: string | null) => this.write(this.path(e), text === null ? null : { ...e, text, updated: `${new Date().toISOString().slice(0, 19)}Z` });
  async templates() {
    if ((await this.list()).has("templates.json")) return this.read<Awaited<ReturnType<Store["templates"]>>>("templates.json");
    return { groups: [] };
  }
  async track(day: string) {
    const path = `tracks/${day}.gpx`;
    if (!(await this.list()).has(path)) return [];
    const doc = new DOMParser().parseFromString(await this.read<string>(path), "application/xml");
    return [...doc.querySelectorAll("trkpt")].map((p) => ({ lat: Number(p.getAttribute("lat")), lon: Number(p.getAttribute("lon")) }));
  }
  private named = async <T extends { name: string }>(folder: string) => (await Promise.all((await this.under(folder)).map((p) => this.read<T>(p)))).sort((a, b) => a.name.localeCompare(b.name, "de"));
  routes = () => this.named<SavedRoute>("routes/");
  putRoute = (r: SavedRoute) => this.write(`routes/${r.id}.json`, r);
  dropRoute = (id: string) => this.write(`routes/${id}.json`, null);
  places = () => this.named<Place>("places/");
  putPlace = (p: Place) => this.write(`places/${p.id}.json`, p);
  dropPlace = (id: string) => this.write(`places/${id}.json`, null);
}

const ACCESS = "sailrouting-zugang";
export const access = (): Access | null => JSON.parse(localStorage.getItem(ACCESS) ?? "null");
export const setAccess = (a: Access | null) => (a ? localStorage.setItem(ACCESS, JSON.stringify(a)) : localStorage.removeItem(ACCESS));

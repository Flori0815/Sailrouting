import type { Stage } from "./weather.ts";
import type { Answer, ForecastIndex, Job, Plan, Request, Target, TargetWind } from "./types.ts";

/** Gespräch mit dem Rechenfaden; eine Anfrage nach der anderen */
export class Client {
  private worker!: Worker;
  private open = new Map<number, { by: Worker; done: (a: Answer) => void; fail: (e: Error) => void }>();
  private last = 0;
  private broken: Error | null = null;
  ready: Promise<ForecastIndex>;

  /** Mit `play` rechnet er mit erfundenem oder vergangenem Wetter statt der Vorhersage */
  constructor(play: Stage | null = null) {
    const { worker, ready } = this.start(play);
    this.worker = worker;
    this.ready = ready;
    ready.catch((e: Error) => {
      this.broken = e;
      this.drop(e);
    });
  }

  private start(play: Stage | null) {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.postMessage(play);
    const ready = new Promise<ForecastIndex>((resolve, reject) => {
      worker.onerror = (e) => reject(new Error(e.message || "Der Rechenfaden startet nicht"));
      worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        if (data.kind === "ready") resolve(data.forecast);
        else if (data.kind === "failed") reject(new Error(data.error));
        else {
          this.open.get(data.id)?.done(data);
          this.open.delete(data.id);
          this.retire(worker);
        }
      };
    });
    return { worker, ready };
  }

  /**
   * Neue Vorhersage laden. Bis sie da ist, rechnet der alte Faden weiter; scheitert das Laden, bleibt er.
   * `swap` läuft unmittelbar vor dem Wechsel, noch vor jeder Rechnung mit dem neuen Wetter
   */
  async renew(swap: (f: ForecastIndex) => void) {
    const { worker, ready } = this.start(null);
    try {
      const forecast = await ready;
      swap(forecast);
      const old = this.worker;
      [this.worker, this.ready, this.broken] = [worker, ready, null];
      this.retire(old);
    } catch (e) {
      worker.terminate();
      throw e;
    }
  }
  /** Ein abgelöster Faden endet, sobald er nichts mehr schuldet */
  private retire(worker: Worker) {
    if (worker !== this.worker && ![...this.open.values()].some((o) => o.by === worker)) worker.terminate();
  }

  close() {
    this.worker.terminate();
    this.drop(new Error("Abgebrochen"));
  }
  private drop(why: Error) {
    for (const { fail } of this.open.values()) fail(why);
    this.open.clear();
  }

  private send<T extends Answer>(job: Job): Promise<T> {
    if (this.broken) return Promise.reject(this.broken);
    return new Promise((resolve, reject) => {
      this.open.set(job.id, { by: this.worker, done: (a) => resolve(a as T), fail: reject });
      this.worker.postMessage(job);
    });
  }

  async plan(request: Request): Promise<Plan> {
    const a = await this.send<Extract<Answer, { kind: "plan" }>>({ id: ++this.last, kind: "plan", request });
    if (!a.plan) throw new Error(a.error);
    return a.plan;
  }

  async target(wind: TargetWind): Promise<Target> {
    return (await this.send<Extract<Answer, { kind: "target" }>>({ id: ++this.last, kind: "target", wind })).target;
  }

  async field(places: Float64Array, time: number): Promise<Float32Array> {
    return (await this.send<Extract<Answer, { kind: "field" }>>({ id: ++this.last, kind: "field", places, time })).values;
  }
}

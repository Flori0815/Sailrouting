import type { Play } from "./weather.ts";
import type { Answer, ForecastIndex, Job, Plan, Request, Target, TargetWind } from "./types.ts";

/** Gespräch mit dem Rechenfaden; eine Anfrage nach der anderen */
export class Client {
  private worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  private open = new Map<number, { done: (a: Answer) => void; fail: (e: Error) => void }>();
  private last = 0;
  private broken: Error | null = null;
  readonly ready: Promise<ForecastIndex>;

  /** Mit `play` rechnet er mit erfundenem Wetter statt der Vorhersage */
  constructor(play: Play | null = null) {
    this.worker.postMessage(play);
    this.ready = new Promise((resolve, reject) => {
      this.worker.onerror = (e) => reject(new Error(e.message || "Der Rechenfaden startet nicht"));
      this.worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        if (data.kind === "ready") resolve(data.forecast);
        else if (data.kind === "failed") {
          this.broken = new Error(data.error);
          reject(this.broken);
          this.drop(this.broken);
        }
        else {
          this.open.get(data.id)?.done(data);
          this.open.delete(data.id);
        }
      };
    });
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
      this.open.set(job.id, { done: (a) => resolve(a as T), fail: reject });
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

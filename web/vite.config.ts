import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Connect } from "vite";

const DATA = ["polar.json", "chart.json", "chart.bin.gz"];
const here = (p: string) => resolve(import.meta.dirname, p);

// data/ gehört auch zu den Rust-Prüfungen und liegt darum nicht in public/
const data: Connect.NextHandleFunction = (req, res, next) => {
  const name = DATA.find((f) => (req.url ?? "").split("?")[0] === `/data/${f}`);
  if (!name) return next();
  createReadStream(here(`../data/${name}`)).pipe(res);
};

export default defineConfig({
  base: "./",
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
  worker: { format: "es" },
  plugins: [
    {
      name: "daten",
      configureServer: (s) => void s.middlewares.use(data),
      writeBundle() {
        mkdirSync(here("dist/data"), { recursive: true });
        for (const f of DATA) copyFileSync(here(`../data/${f}`), here(`dist/data/${f}`));
      },
    },
    {
      name: "lizenzen",
      apply: "build",
      generateBundle() {
        const own = here("../THIRD_PARTY.md");
        const text = (existsSync(own) ? readFileSync(own, "utf8") : "") + "\n# MapLibre GL JS\n\n" + readFileSync(here("node_modules/maplibre-gl/LICENSE.txt"), "utf8");
        this.emitFile({ type: "asset", fileName: "lizenzen.txt", source: text });
      },
    },
  ],
});

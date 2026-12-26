import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "rolldown";
import { defineConfig, type Connect } from "vite";

const DATA = ["polar.json", "chart.json", "chart.bin.gz"];
const LICENSES = [["MapLibre GL JS", "maplibre-gl/LICENSE.txt"], ["suncalc", "suncalc/LICENSE"], ["Anthropic SDK", "@anthropic-ai/sdk/LICENSE"]];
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
      // Der Planer für Claude Code, siehe src/toern.ts
      name: "toern",
      async closeBundle() {
        if (!existsSync(here("dist/index.html"))) return;
        await build({ input: here("src/toern.ts"), platform: "node", external: [/^node:/, "@anthropic-ai/sdk"], output: { file: here("dist/toern.mjs"), format: "esm" } });
        copyFileSync(here("src/pkg/router_bg.wasm"), here("dist/toern.wasm"));
      },
    },
    {
      name: "lizenzen",
      apply: "build",
      generateBundle() {
        const own = here("../THIRD_PARTY.md");
        const text = (existsSync(own) ? readFileSync(own, "utf8") : "") + LICENSES.map(([name, file]) => `\n# ${name}\n\n${readFileSync(here(`node_modules/${file}`), "utf8")}`).join("");
        this.emitFile({ type: "asset", fileName: "lizenzen.txt", source: text });
      },
    },
  ],
});

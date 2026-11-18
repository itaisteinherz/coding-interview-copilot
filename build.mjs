import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";

const entries = [
  "src/page/bridge",
  "src/content/relay",
  "src/background/service-worker",
  "src/sidepanel/main",
  "src/options/main",
];

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

await build({
  entryPoints: entries.map((e) => `${e}.ts`),
  outdir: "dist",
  outbase: ".",
  bundle: true,
  format: "iife",
  target: "chrome116",
  sourcemap: false,
  logLevel: "info",
});

cpSync("static", "dist", { recursive: true });

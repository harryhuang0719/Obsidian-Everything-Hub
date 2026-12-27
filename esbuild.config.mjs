import esbuild from "esbuild";
import process from "process";
import { readFileSync } from "node:fs";

const prod = process.argv[2] === "production";

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  banner: { js: `/*! MiniSearch\n${readFileSync(new URL("./node_modules/minisearch/LICENSE.txt", import.meta.url), "utf8")}\n*/` },
  platform: "browser",
  external: [
    "obsidian",
    "electron",
    "child_process",
    "os",
    "path",
    "fs",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
  ],
  format: "cjs",
  target: "es2022",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: "main.js",
  minify: prod,
});

if (prod) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}

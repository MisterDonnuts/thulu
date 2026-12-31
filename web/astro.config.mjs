import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import { octopusMessages } from "./i18n.vite.mjs";

const inlineScript = /<script\b(?![^>]*\ssrc=)[^>]*>/gi;
const inlineHandler = /<[a-z][^>]*\son[a-z]+\s*=/gi;

async function htmlFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await htmlFiles(p)));
    else if (e.name.endsWith(".html")) out.push(p);
  }
  return out;
}

const noInlineScript = {
  name: "octopus:no-inline-script",
  hooks: {
    "astro:build:done": async ({ dir, logger }) => {
      const root = fileURLToPath(dir);
      const bad = [];
      for (const f of await htmlFiles(root)) {
        const html = await readFile(f, "utf8");
        for (const m of html.matchAll(inlineScript)) bad.push(`${f}: ${m[0]}`);
        for (const m of html.matchAll(inlineHandler)) bad.push(`${f}: ${m[0]}`);
      }
      if (bad.length) {
        throw new Error(
          `inline script in the build; the dashboard CSP will block it:\n${bad.join("\n")}`,
        );
      }
      logger.info("no inline script in the build");
    },
  },
};

const diffsNeverLoaded = new Map([
  ["./backends/highlights.js", "/@pierre/diffs/"],
  ["shiki/engine/oniguruma", "/@pierre/diffs/"],
  ["shiki/wasm", "/@pierre/diffs/"],
  ["@pierre/highlights/themes/loader", "/@pierre/diffs/"],
  ["@pierre/theming/themes", "/@pierre/diffs/"],
]);
const neverLoaded = fileURLToPath(new URL("./src/lib/diff/never-loaded.ts", import.meta.url));

const diffsReplaced = new Map([
  [
    "../utils/hostTheme.js",
    fileURLToPath(new URL("./src/lib/diff/host-theme.ts", import.meta.url)),
  ],
]);

const diffsStubs = {
  name: "octopus:diffs-stubs",
  enforce: "pre",
  resolveId(source, importer) {
    const from = importer?.replaceAll("\\", "/") ?? "";
    if (!from.includes("/@pierre/diffs/")) return null;
    const replaced = diffsReplaced.get(source);
    if (replaced) return replaced;
    const pkg = diffsNeverLoaded.get(source);
    if (pkg && from.includes(pkg)) return neverLoaded;
    return null;
  },
};

export default defineConfig({
  server: { port: 4321, strictPort: true },
  vite: {
    build: { assetsInlineLimit: 0 },
    plugins: [octopusMessages(), diffsStubs],
    resolve: {
      alias: [
        {
          find: /^shiki\/langs$/,
          replacement: fileURLToPath(new URL("./src/lib/diff/shiki-langs.ts", import.meta.url)),
        },
      ],
    },
  },
  integrations: [noInlineScript],
});

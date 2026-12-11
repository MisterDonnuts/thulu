import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import { octopusMessages } from "./i18n.vite.mjs";

// The daemon's CSP (internal/middleware/security.go) silently blocks inline <script> and on*=
// handlers; fail the build instead.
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

// The parts of @pierre/diffs the Changes tab never loads (see src/lib/diff/never-loaded.ts):
// specifier → the package whose dist imports it. Matching the importer keeps other packages'
// imports of the same specifier untouched.
const diffsNeverLoaded = new Map([
  ["./backends/highlights.js", "/@pierre/diffs/"],
  ["shiki/engine/oniguruma", "/@pierre/diffs/"],
  ["shiki/wasm", "/@pierre/diffs/"],
  ["@pierre/highlights/themes/loader", "/@pierre/diffs/"],
  ["@pierre/theming/themes", "/@pierre/diffs/"],
]);
const neverLoaded = fileURLToPath(new URL("./src/lib/diff/never-loaded.ts", import.meta.url));

// The library's per-file theme <style>, which the CSP refuses, replaced by a constructable sheet
// (src/lib/diff/host-theme.ts).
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
  // Strict: lib/auth.ts sends API calls to :8585 only from this port, so a dev server that moved
  // to 4322 would send every call to itself.
  server: { port: 4321, strictPort: true },
  // 0 stops Astro inlining small scripts, which the CSP would block.
  vite: {
    build: { assetsInlineLimit: 0 },
    plugins: [octopusMessages(), diffsStubs],
    resolve: {
      // @pierre/diffs imports shiki's whole language table; the Changes tab ships a curated one
      // (src/lib/diff/shiki-langs.ts). Exact match only: shiki/langs/<id>.mjs still resolves.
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

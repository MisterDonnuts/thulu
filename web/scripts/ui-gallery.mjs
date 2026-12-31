import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { octopusMessages } from "../i18n.vite.mjs";

const web = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(web, ".gallery");
const sprite = readFileSync(join(web, "src/components/IconSprite.astro"), "utf8").replace(
  /^---[\s\S]*?---/,
  "",
);

const openFromDisk = {
  name: "gallery:open-from-disk",
  enforce: "post",
  transformIndexHtml: (html) =>
    html
      .replace("<!--sprite-->", () => sprite)
      .replace(/<script type="module" crossorigin/g, "<script defer")
      .replace(/ crossorigin(?=[ >])/g, ""),
};

await build({
  configFile: false,
  root: join(web, "gallery"),
  base: "./",
  logLevel: "warn",
  plugins: [octopusMessages(), openFromDisk],
  build: {
    outDir,
    emptyOutDir: true,
    modulePreload: false,
    chunkSizeWarningLimit: 4096,
    rollupOptions: { output: { format: "iife" } },
  },
});
console.log(join(outDir, "index.html"));

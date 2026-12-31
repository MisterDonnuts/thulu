import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { rulesOf, styleBlocks } from "./css-rules.mjs";
import { isToken, markupFindings } from "./ui-guard-markup.mjs";

const LIBRARY = [
  /^styles\/(tokens|base|page|primitives)\.css$/,
  /^styles\/primitives\/[^/]+\.css$/,
  /^lib\/ui(\/[^/]+)?\.ts$/,
  /^components\/[^/]+\.astro$/,
];

export function isLibrary(path) {
  return LIBRARY.some((re) => re.test(path));
}

export function families(src) {
  return readdirSync(join(src, "styles", "primitives"))
    .filter((n) => n.endsWith(".css") && isLibrary(`styles/primitives/${n}`))
    .map((n) => n.slice(0, -4));
}

const LAYOUT =
  /^(display|(row-|column-)?gap|margin(-[a-z-]+)?|(min-|max-)?(width|height|inline-size|block-size)|box-sizing|flex(-[a-z]+)?|align-[a-z]+|justify-[a-z]+|place-[a-z]+|grid(-[a-z-]+)?|order|position|inset(-[a-z-]+)?|top|right|bottom|left|z-index|overflow(-[a-z]+)?|container(-[a-z]+)?|aspect-ratio|object-(fit|position)|white-space|text-overflow|text-align|word-break|scroll-[a-z-]+|overscroll-[a-z-]+|scrollbar-(width|gutter)|visibility|contain|content-visibility|isolation|pointer-events|columns|column-(count|width))$/;
const SPACING = /^((grid-)?(row-|column-)?gap|margin(-[a-z-]+)?)$/;
const RAW_LENGTH =
  /(^|[\s(,*/+-])-?(\d*\.)?\d*[1-9]\d*(\.\d+)?(px|r?em|pt|pc|cm|mm|in|q|r?ch|r?ex|r?lh)\b/i;
const RAW_COLOR = /#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch|oklab|lab|lch|hwb)a?\(/i;

const AT_RULES =
  /@(?!media|supports|layer|container|document|scope|keyframes|property|import|page)[\w-]+(?=[^;{}]*\{)/g;
const LIBRARY_KEYFRAMES = /@keyframes\s+octopus-[\w-]+/g;
const FOREIGN_IMPORT = /@import\s+(?!["']\.)[^;]*/g;

function cssFindings(path, text) {
  const out = [];
  const css = path.endsWith(".astro") ? styleBlocks(text) : [{ css: text, lineOffset: 0 }];
  for (const block of css) {
    const plain = block.css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
    for (const re of [AT_RULES, LIBRARY_KEYFRAMES, FOREIGN_IMPORT])
      for (const m of plain.matchAll(re)) {
        const line = plain.slice(0, m.index).split("\n").length + block.lineOffset;
        const fix = "fonts, library animations and imported sheets belong to the library";
        out.push({ rule: "look", key: m[0].replace(/\s+/g, " "), line, fix });
      }
  }
  for (const rule of rulesOf(path, text)) {
    const at = [...rule.context, rule.selectors.join(", ")].join(" ");
    for (const { prop, value } of rule.decls) {
      const add = (name, fix) =>
        out.push({ rule: name, key: `${at} { ${prop} }`, line: rule.line, fix });
      if (prop.startsWith("--")) {
        if (isToken(prop)) add("token", "only tokens.css sets a token");
        else if (RAW_COLOR.test(value)) add("raw", "use a colour token");
      } else if (!LAYOUT.test(prop)) {
        add("look", "looks belong to the library: add a variant or a component");
      } else if (SPACING.test(prop) && RAW_LENGTH.test(value)) {
        add("raw", "use a --s-* token");
      }
    }
  }
  return out;
}

const LIBRARY_RULES = ["inline", "token", "sheet", "file"];
const SCANNED = [".css", ".astro", ".ts", ".json"];
const UNSCANNED = /\.(test\.ts|md)$|^components\/parity-[\w-]+\.ts$/;
const PUBLIC = "../public/";

export function findings(path, text) {
  const ext = extname(path);
  const at = (f) => ({ file: path, ...f });
  if (path.startsWith(PUBLIC) ? ext !== ".js" : !SCANNED.includes(ext))
    return [at({ rule: "file", key: ext, line: 1, fix: "the guard does not read this file type" })];
  const markup = ext === ".css" ? [] : markupFindings(path, text);
  if (isLibrary(path)) {
    const own = markup.filter((f) => LIBRARY_RULES.includes(f.rule));
    const fix = "its styles live in styles/primitives";
    if (ext === ".astro")
      for (const { lineOffset } of styleBlocks(text))
        own.push({ rule: "sheet", key: "<style", line: lineOffset + 1, fix });
    return own.map(at);
  }
  const css = ext === ".css" || ext === ".astro" ? cssFindings(path, text) : [];
  return [...css, ...markup].map(at);
}

function* walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

export function isSource(path) {
  if (path.startsWith(PUBLIC)) return /\.(css|m?js|html?)$/.test(path);
  return !UNSCANNED.test(path);
}

export function* sources(src) {
  const all = [src, join(src, PUBLIC)].filter((d) => existsSync(d)).flatMap((d) => [...walk(d)]);
  for (const path of all) {
    const name = relative(src, path).replaceAll("\\", "/");
    if (isSource(name)) yield name;
  }
}

export function scan(src, only) {
  return [...(only ?? sources(src))].flatMap((p) =>
    findings(p, readFileSync(join(src, p), "utf8")),
  );
}

export function tally(list) {
  const out = {};
  for (const f of list) {
    const key = `${f.rule}: ${f.key}`;
    const file = (out[f.file] ??= {});
    file[key] = (file[key] ?? 0) + 1;
  }
  return out;
}

export function total(counts) {
  return Object.values(counts).reduce(
    (n, file) => n + Object.values(file).reduce((a, b) => a + b, 0),
    0,
  );
}

export const REASONS = {
  "third-party-markup": "the markup comes from a dependency and takes no class of ours",
  "browser-api": "a browser API demands this element or property",
  "computed-value": "the value is data known only at runtime",
  "no-stylesheet": "the document renders where the library's CSS does not load",
};
export const MAX_DAYS = 180;
const DAY = 86_400_000;

export function exceptionId(e) {
  const body = [e.file, e.finding, e.reason, e.why, [...e.tried].sort().join(), e.expires];
  return createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16);
}

export function exceptionErrors(e, known, today = new Date()) {
  const errs = [];
  if (!e.file || !e.finding) errs.push("needs the file and the exact finding");
  if (!Object.hasOwn(REASONS, e.reason))
    errs.push(`reason must be one of: ${Object.keys(REASONS).join(", ")}`);
  if (typeof e.why !== "string" || e.why.trim().split(/\s+/).length < 12)
    errs.push("why must explain, in 12 words or more, what the library cannot do");
  const tried = new Set(e.tried ?? []);
  if (tried.size < 2) errs.push("tried must name two families or more");
  for (const t of tried) if (!known.includes(t)) errs.push(`tried: no family called ${t}`);
  const left = /^\d{4}-\d{2}-\d{2}$/.test(e.expires ?? "")
    ? (Date.parse(e.expires) - today.getTime()) / DAY
    : NaN;
  if (Number.isNaN(left)) errs.push("expires must be a YYYY-MM-DD date");
  else if (left < 0) errs.push(`expired on ${e.expires}`);
  else if (left > MAX_DAYS) errs.push(`expires at most ${MAX_DAYS} days from today`);
  return errs;
}

export function compare(found, debt, exceptions = []) {
  const allowed = structuredClone(debt);
  for (const e of exceptions) {
    const file = (allowed[e.file] ??= {});
    file[e.finding] = (file[e.finding] ?? 0) + 1;
  }
  const counts = tally(found);
  const fresh = found.filter((f) => {
    const key = `${f.rule}: ${f.key}`;
    return counts[f.file][key] > (allowed[f.file]?.[key] ?? 0);
  });
  const stale = [];
  for (const [file, keys] of Object.entries(allowed))
    for (const [key, n] of Object.entries(keys))
      if ((counts[file]?.[key] ?? 0) < n) stale.push(`${file} ${key}`);
  return { fresh, stale };
}

export function format(f) {
  return `${f.file}:${f.line} [${f.rule}] ${f.key} -> ${f.fix}`;
}

export function readJSON(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

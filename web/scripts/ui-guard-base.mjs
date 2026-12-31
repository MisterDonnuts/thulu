import { spawnSync } from "node:child_process";
import { redefinitions } from "./primitives-guard.mjs";
import { findings, isSource, tally } from "./ui-guard.mjs";

export const DEBT = "scripts/ui-debt.json";
export const EXCEPTIONS = "scripts/ui-exceptions.json";
export const APPROVED = "scripts/ui-exceptions-approved.json";
export const RESTYLES = "scripts/primitives-guard.exceptions.json";
const GUARD = [
  DEBT,
  EXCEPTIONS,
  APPROVED,
  RESTYLES,
  "scripts/ui-guard*",
  "scripts/primitives-guard*",
  "scripts/css-rules.mjs",
  "../.claude",
];

function git(web, args, input) {
  const r = spawnSync("git", args, { cwd: web, input, maxBuffer: 1 << 29 });
  return r.status === 0 ? r.stdout : undefined;
}
const line = (web, ...args) => git(web, args)?.toString().trim() || undefined;
const commit = (web, ref) => line(web, "rev-parse", "-q", "--verify", `${ref}^{commit}`);

function introduction(web, range) {
  const args = ["log", "--topo-order", "--reverse", "--diff-filter=A", "--format=%H", range];
  return line(web, ...args, "--", DEBT)?.split("\n")[0];
}

function comparable(web) {
  if (line(web, "rev-parse", "--is-shallow-repository") !== "false")
    throw new Error("there is no full git history here: git fetch --unshallow");
}

const holdsDebt = (web, at) => git(web, ["cat-file", "-e", `${at}:./${DEBT}`]) !== undefined;

export function mergeBase(web, named) {
  comparable(web);
  const ref = named || ["origin/main", "main"].find((r) => commit(web, r));
  if (named && !commit(web, named)) throw new Error(`UI_BASE names no commit here: ${named}`);
  const head = commit(web, "HEAD");
  let base = ref && line(web, "merge-base", "HEAD", ref);
  if (ref && !base) throw new Error(`HEAD and ${ref} share no history`);
  if (base === head && !line(web, "status", "--porcelain", "--", "src", "scripts", "public"))
    base = commit(web, "HEAD^1");
  if (base && holdsDebt(web, base)) return base;
  const first = introduction(web, base ? `${base}..HEAD` : "HEAD");
  if (!first) throw new Error(`no commit to compare with holds web/${DEBT}`);
  return first;
}

export function releaseBase(web) {
  comparable(web);
  const tag = line(web, "describe", "--tags", "--abbrev=0", "--match", "v*", "HEAD");
  const base = tag && holdsDebt(web, tag) ? commit(web, tag) : introduction(web, "HEAD");
  if (!base) throw new Error(`no commit to compare with holds web/${DEBT}`);
  return base;
}

function readFiles(web, at, paths) {
  const out = git(web, ["cat-file", "--batch"], paths.map((p) => `${at}:./${p}\n`).join(""));
  const files = new Map();
  let i = 0;
  for (const path of paths) {
    const end = out.indexOf(10, i);
    const size = Number(out.toString("utf8", i, end).split(" ")[2]);
    files.set(path, out.toString("utf8", end + 1, end + 1 + size));
    i = end + 2 + size;
  }
  return files;
}

export function treeAt(web, at) {
  const listed = git(web, ["ls-tree", "-r", "-z", "--name-only", at, "--", "src", "public"]);
  const paths = listed.toString().split("\0").filter(Boolean);
  const name = (p) => (p.startsWith("src/") ? p.slice(4) : `../${p}`);
  const files = readFiles(
    web,
    at,
    paths.filter((p) => isSource(name(p))),
  );
  return new Map([...files].map(([p, text]) => [name(p), text]));
}

export function jsonAt(web, at, path, fallback) {
  const text = git(web, ["show", `${at}:./${path}`]);
  return text ? JSON.parse(text.toString()) : fallback;
}

const sum = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
const over = (now, was) => Object.keys(now).filter((k) => now[k] > (was[k] ?? 0));

export function growthOf(now, tree, exists, countsIn) {
  const gone = [...tree.keys()].filter((f) => !exists(f));
  const grew = [];
  const moved = [];
  const before = {};
  for (const file of Object.keys(now).sort()) {
    if (tree.has(file)) {
      before[file] = countsIn(file, file);
    } else {
      const fits = gone
        .map((from) => ({ from, counts: countsIn(file, from) }))
        .filter((c) => !over(now[file], c.counts).length)
        .sort((a, b) => sum(a.counts) - sum(b.counts));
      if (fits.length) {
        const { from, counts } = fits[0];
        gone.splice(gone.indexOf(from), 1);
        moved.push(`${from} -> ${file}`);
        before[file] = counts;
      }
    }
    for (const key of over(now[file], before[file] ?? {}))
      grew.push(`${file} ${key}: ${before[file]?.[key] ?? 0} -> ${now[file][key]}`);
  }
  return { grew, moved, before };
}

export function debtIn(tree, exceptions) {
  return (file, from) => {
    const counts = tally(findings(file, tree.get(from)))[file] ?? {};
    for (const e of exceptions) if (e.file === from && counts[e.finding]) counts[e.finding] -= 1;
    return counts;
  };
}

export function restylesIn(tree, primitives) {
  return (file, from) =>
    /\.(css|astro)$/.test(from)
      ? Object.fromEntries(
          redefinitions(file, tree.get(from), primitives).map((h) => [h.selector, 1]),
        )
      : {};
}

export function guardChanges(web, base) {
  const changed = line(web, "diff", "--name-only", base, "--", ...GUARD)?.split("\n") ?? [];
  const fresh = line(web, "ls-files", "-o", "--exclude-standard", "--full-name", "--", ...GUARD);
  return [...new Set([...changed, ...(fresh?.split("\n") ?? [])])].sort();
}

export function lastCommitted(web, path) {
  return git(web, ["show", `HEAD:./src/${path}`])?.toString();
}

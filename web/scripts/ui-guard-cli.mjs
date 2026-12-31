import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compare,
  exceptionErrors,
  exceptionId,
  families,
  findings,
  format,
  isSource,
  readJSON,
  scan,
  tally,
  total,
} from "./ui-guard.mjs";
import {
  APPROVED,
  DEBT,
  EXCEPTIONS,
  RESTYLES,
  debtIn,
  growthOf,
  guardChanges,
  jsonAt,
  lastCommitted,
  mergeBase,
  releaseBase,
  restylesIn,
  treeAt,
} from "./ui-guard-base.mjs";
import { libraryClasses } from "./primitives-guard.mjs";

const FILES = {
  debt: DEBT,
  exceptions: EXCEPTIONS,
  approved: APPROVED,
  restyles: RESTYLES,
};
const here = join(dirname(fileURLToPath(import.meta.url)), "..");

function load(web) {
  return Object.fromEntries(Object.entries(FILES).map(([k, p]) => [k, readJSON(join(web, p))]));
}

function save(web, name, value) {
  writeFileSync(join(web, FILES[name]), JSON.stringify(value, null, 2) + "\n");
}

function sorted(counts) {
  const byKey = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return byKey(Object.fromEntries(Object.entries(counts).map(([f, k]) => [f, byKey(k)])));
}

function since(web, base) {
  const { debt, restyles } = load(web);
  const src = join(web, "src");
  const tree = treeAt(web, base);
  const exists = (f) => existsSync(join(src, f));
  const countsIn = debtIn(tree, jsonAt(web, base, EXCEPTIONS, []));
  const listed = growthOf(debt, tree, exists, countsIn);
  const selectors = Object.fromEntries(
    Object.entries(restyles).map(([f, list]) => [f, Object.fromEntries(list.map((x) => [x, 1]))]),
  );
  const restyled = growthOf(selectors, tree, exists, restylesIn(tree, libraryClasses(src)));
  return { grew: [...listed.grew, ...restyled.grew], moved: listed.moved, tree, countsIn };
}

function announce(web, base, moved) {
  const files = guardChanges(web, base);
  if (!files.length) return;
  const was = (path, empty) => jsonAt(web, base, path, empty);
  const { debt, exceptions, approved } = load(web);
  const known = new Set(was(APPROVED, []).map((a) => a.id));
  const asked = new Set(was(EXCEPTIONS, []).map(exceptionId));
  const old = was(DEBT, undefined);
  const lines = [
    ...files,
    ...approved
      .filter((a) => !known.has(a.id))
      .map((a) => `NEW APPROVAL ${a.id}: ${a.file} ${a.finding}`),
    ...exceptions
      .filter((e) => !asked.has(exceptionId(e)))
      .map((e) => `NEW EXCEPTION ${e.file} ${e.finding}: ${e.why}`),
    ...moved.map((m) => `DEBT MOVED ${m}`),
    old ? `DEBT ${total(old)} -> ${total(debt)}` : `DEBT LIST IS NEW: ${total(debt)}`,
  ];
  const title = "OWNER REVIEW: this branch changes the library guard, its debt or its approvals";
  const rule = "=".repeat(title.length);
  console.log([rule, title, rule, ...lines.map((l) => `  ${l}`), rule].join("\n"));
  if (!process.env.GITHUB_ACTIONS) return;
  const plain = (text) => text.replace(/%/g, "%25").replace(/\r?\n/g, " ");
  for (const f of files) console.log(`::warning file=${f},line=1,title=${title}::${plain(f)}`);
  for (const l of lines.slice(files.length)) console.log(`::warning title=${title}::${plain(l)}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [`## ${title}`, "", "```", ...lines, "```", ""].join("\n"),
    );
}

function unlisted(web) {
  const { debt, exceptions } = load(web);
  return compare(scan(join(web, "src")), debt, exceptions);
}

function byAge(fresh, { tree, countsIn }) {
  const counts = tally(fresh);
  const was = {};
  const isOld = (f) => {
    if (!tree.has(f.file)) return false;
    was[f.file] ??= countsIn(f.file, f.file);
    const key = `${f.rule}: ${f.key}`;
    return (was[f.file][key] ?? 0) >= counts[f.file][key];
  };
  return { old: fresh.filter(isOld), added: fresh.filter((f) => !isOld(f)) };
}

function perFileAndRule(list) {
  const out = {};
  for (const f of list) out[`${f.file} [${f.rule}]`] = (out[`${f.file} [${f.rule}]`] ?? 0) + 1;
  return Object.entries(out).map(([k, n]) => `  ${n}  ${k}`);
}

function check(web) {
  const { debt, exceptions, approved } = load(web);
  const src = join(web, "src");
  const base = mergeBase(web, process.env.UI_BASE);
  const past = since(web, base);
  announce(web, base, past.moved);
  const { fresh, stale } = unlisted(web);
  const { old, added } = byAge(fresh, past);
  const bad = exceptions.flatMap((e) =>
    exceptionErrors(e, families(src)).map((m) => `${e.file} ${e.finding}: ${m}`),
  );
  for (const f of added) console.error(format(f));
  if (old.length) {
    console.error(
      `already in the code at ${base.slice(0, 8)}, and the debt list does not name it:`,
    );
    for (const l of [...perFileAndRule(old), ...old.map(format)]) console.error(l);
    console.error("fix them, or the owner accepts them as debt: npm run ui:adopt");
  }
  for (const s of stale) console.error(`gone, run "npm run ui:shrink": ${s}`);
  for (const b of bad) console.error(`exception: ${b}`);
  for (const g of past.grew) console.error(`debt grew since ${base.slice(0, 8)}: ${g}`);
  const waiting = pendingOf({ exceptions, approved }).length;
  console.log(
    `ui debt: ${total(debt)}, exceptions: ${exceptions.length} (${waiting} wait for the owner), compared with ${base.slice(0, 8)}`,
  );
  return fresh.length + stale.length + bad.length + past.grew.length ? 1 : 0;
}

function adopt(web) {
  const { debt } = load(web);
  const { old } = byAge(unlisted(web).fresh, since(web, mergeBase(web, process.env.UI_BASE)));
  const next = structuredClone(debt);
  for (const [file, keys] of Object.entries(tally(old)))
    for (const [key, n] of Object.entries(keys)) (next[file] ??= {})[key] = n;
  save(web, "debt", sorted(next));
  console.log(`ui debt: ${total(debt)} -> ${total(next)}`);
  return 0;
}

function shrink(web) {
  const { debt } = load(web);
  const now = tally(scan(join(web, "src")));
  const next = {};
  for (const [file, keys] of Object.entries(debt))
    for (const [key, n] of Object.entries(keys)) {
      const left = Math.min(n, now[file]?.[key] ?? 0);
      if (left) (next[file] ??= {})[key] = left;
    }
  save(web, "debt", sorted(next));
  console.log(`ui debt: ${total(debt)} -> ${total(next)}`);
  return 0;
}

function rename(web, from, to) {
  const { debt } = load(web);
  if (!debt[from] || debt[to] || existsSync(join(web, "src", from))) {
    console.error("rename OLD NEW: OLD must hold debt and be gone, NEW must hold none");
    return 1;
  }
  debt[to] = debt[from];
  delete debt[from];
  save(web, "debt", sorted(debt));
  return 0;
}

function pendingOf({ exceptions, approved }) {
  const ids = new Set(approved.map((a) => a.id));
  return exceptions.filter((e) => !ids.has(exceptionId(e)));
}

function show(e) {
  return [
    `${e.file}  ${e.finding}`,
    `  reason:  ${e.reason}`,
    `  why:     ${e.why}`,
    `  tried:   ${(e.tried ?? []).join(", ")}`,
    `  expires: ${e.expires}`,
  ].join("\n");
}

function release(web) {
  const data = load(web);
  const waiting = pendingOf(data);
  for (const e of waiting) console.error(show(e));
  if (waiting.length) {
    console.error(
      `${waiting.length} exceptions wait for the owner: npm --prefix web run ui:approve, in a terminal`,
    );
    return 1;
  }
  const base = releaseBase(web);
  const { grew } = since(web, base);
  if (grew.length) {
    for (const g of grew) console.error(`debt grew since ${base.slice(0, 8)}: ${g}`);
    console.error("ui debt only shrinks: move these to the library");
    return 1;
  }
  console.log(`ui debt: ${total(data.debt)}, no exception waits for approval`);
  return 0;
}

function ask(tty, question) {
  process.stdout.write(question);
  const buf = Buffer.alloc(256);
  return buf.toString("utf8", 0, readSync(tty, buf, 0, 256, null)).trim();
}

function approve(web) {
  const data = load(web);
  let tty;
  try {
    tty = openSync("/dev/tty", "r");
  } catch {
    console.error("ui:approve needs a person at a terminal");
    return 1;
  }
  const live = new Set(data.exceptions.map(exceptionId));
  const approved = data.approved.filter((a) => live.has(a.id));
  for (const e of pendingOf(data)) {
    const id = exceptionId(e);
    if (
      ask(tty, `\n${show(e)}\nType ${id.slice(0, 4)} to approve, Enter to skip: `) ===
      id.slice(0, 4)
    )
      approved.push({ id, file: e.file, finding: e.finding });
  }
  closeSync(tty);
  save(web, "approved", approved);
  return release(web);
}

function hook() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const file = input.tool_input?.file_path;
  if (!file) return 0;
  const m = /^(.*\/web)\/(src|scripts)\/(.+)$/.exec(resolve(file));
  if (!m) return 0;
  const [, web, dir, rest] = m;
  if (!existsSync(join(web, FILES.debt))) return 0;
  if (input.hook_event_name === "PreToolUse") {
    if (dir !== "scripts" || !/^ui-(debt|exceptions-approved)\.json$/.test(rest)) return 0;
    console.error(
      "Nobody edits this file by hand. Debt only shrinks (npm run ui:shrink) and only the owner approves exceptions (npm run ui:approve).",
    );
    return 2;
  }
  if (dir !== "src" || !isSource(rest) || !existsSync(file)) return 0;
  const { debt, exceptions } = load(web);
  const listed = debt[rest] ?? {};
  const committed = tally(findings(rest, lastCommitted(web, rest) ?? ""))[rest] ?? {};
  const allowed = { ...listed };
  for (const [key, n] of Object.entries(committed)) allowed[key] = Math.max(n, listed[key] ?? 0);
  const { fresh } = compare(scan(join(web, "src"), [rest]), { [rest]: allowed }, exceptions);
  if (!fresh.length) return 0;
  console.error(
    [
      "This UI bypasses the component library (web/src/components/README.md):",
      ...fresh.slice(0, 15).map(format),
      fresh.length > 15 ? `and ${fresh.length - 15} more` : "",
      "Use the component, add a variant to its family, or create a component in the library.",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return 2;
}

const commands = { check, shrink, adopt, rename, release, approve, hook: () => hook() };
const [cmd = "check", ...args] = process.argv.slice(2);
if (!Object.hasOwn(commands, cmd)) {
  console.error(`ui-guard-cli.mjs ${Object.keys(commands).join(" | ")}`);
  process.exit(1);
}
try {
  process.exit(commands[cmd](here, ...args));
} catch (e) {
  console.error(`ui guard: ${e.message}`);
  process.exit(1);
}

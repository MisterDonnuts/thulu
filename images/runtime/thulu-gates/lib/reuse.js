
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { writeJSON } from "./cache.js";
import { sha256, tryJSON } from "./util.js";

// Bump when the stored shape changes, so old entries are not read.
const REPORT_CACHE_SCHEMA = 1;

export function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export function configHash(cfg) {
  const rest = { ...cfg };
  for (const k of ["accept_unverified", "source", "profile"]) delete rest[k];
  return sha256(stable(rest)).slice(0, 16);
}

export function quarantineHash(path) {
  let tests = [];
  try {
    const doc = tryJSON(readFileSync(path, "utf8"));
    if (doc && Array.isArray(doc.tests)) tests = doc.tests.map((e) => `${e.project || ""}\0${e.id}`).sort();
  } catch {
    // No file: no quarantine.
  }
  return sha256(JSON.stringify(tests)).slice(0, 16);
}

export function reuseKey({ head, base, version, cfg, quarantinePath }) {
  return sha256(JSON.stringify([REPORT_CACHE_SCHEMA, head, base, version, configHash(cfg), quarantineHash(quarantinePath)])).slice(0, 40);
}

export function createReportStore({ dir, log = () => {} }) {
  const pathOf = (key) => join(dir, `${key}.json`);
  return {
    get(key) {
      try {
        const doc = tryJSON(readFileSync(pathOf(key), "utf8"));
        return doc && doc.schema === REPORT_CACHE_SCHEMA && doc.key === key && Array.isArray(doc.checks) ? doc : undefined;
      } catch {
        return undefined;
      }
    },
    set(key, entry) {
      try {
        writeJSON(pathOf(key), { schema: REPORT_CACHE_SCHEMA, key, ...entry });
      } catch (err) {
        log(`thulu-gates: report cache not written: ${err.message}`);
      }
    },
  };
}

export function plan({ ids, wanted, only, entry, accepted = {} }) {
  const stored = new Map((entry?.checks || []).map((c) => [c.id, c]));
  const measured = new Set(entry?.ran || []);
  const reusable = (id) => measured.has(id) && stored.has(id) && (stored.get(id).status !== "error" || Boolean(accepted[id]));
  const out = new Map();
  for (const id of ids) {
    if (!entry) out.set(id, wanted(id) ? "run" : "leave");
    else if (only) out.set(id, only.includes(id) ? "run" : reusable(id) ? "reuse" : "leave");
    else out.set(id, !wanted(id) ? "leave" : reusable(id) ? "reuse" : "run");
  }
  if (out.get("coverage_new") === "run" && out.get("tests") === "reuse") out.set("tests", "run");
  return { steps: out, stored };
}

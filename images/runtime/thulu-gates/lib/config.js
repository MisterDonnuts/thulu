
import { tryJSON } from "./util.js";

export const CONFIG_PATH = ".thulu/gates.json";

export const DEFAULT_LICENSES = [
  "MIT",
  "MIT-0",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  "Zlib",
  "BSL-1.0",
  "Python-2.0",
  "PSF-2.0",
  "MPL-2.0",
  "BlueOak-1.0.0",
];

export const DEFAULT_WORKERS = 2;

export function workerCount(cfg) {
  const n = cfg?.workers;
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_WORKERS;
}

export function defaults() {
  return {
    coverage_min: 80,
    coverage_warn: 90,
    coverage_min_lines: 20,
    dup_max: 3,
    dup_min_tokens: 50,
    complexity_max: 15,
    mutation_min_efficacy: 70,
    new_package_days: 30,
    critical: [],
    workers: DEFAULT_WORKERS,
    licenses_allow: null,
    semgrep: { configs: ["p/default"], exclude_rules: [] },
    perf: { threshold_pct: 10, rounds: 10, alpha: 0.05, command: null },
    timeouts: {
      default: 600,
      tests: 1800,
      typecheck: 900,
      mutation: 600,
      perf: 1800,
      test_stall: 300,
    },
    commands: {},
    coverage_files: [],
  };
}

function merge(base, over) {
  if (!over || typeof over !== "object" || Array.isArray(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = base && typeof base[k] === "object" && !Array.isArray(base[k]) && base[k] !== null ? merge(base[k], v) : v;
  }
  return out;
}

// The repo config is read from base first so a branch cannot loosen its own gates.
// accept_unverified is read only from the Thulu profile, never from the repo.
export function loadConfig({ baseText, headText, flags, profile = null }) {
  let cfg = defaults();
  const fileText = baseText ?? headText;
  const fromFile = fileText ? tryJSON(fileText) : undefined;
  const warnings = [];
  if (fileText && fromFile === undefined) warnings.push("config_unparsable");
  if (fromFile && typeof fromFile === "object" && !Array.isArray(fromFile)) {
    const rest = { ...fromFile };
    if (rest.accept_unverified !== undefined) warnings.push("config_accept_ignored");
    delete rest.accept_unverified;
    cfg = merge(cfg, rest);
  }
  cfg.accept_unverified = undefined;
  if (profile) {
    const rest = { ...profile };
    delete rest.accept_unverified;
    cfg = merge(cfg, rest);
    cfg.accept_unverified = profile.accept_unverified;
  }
  if (flags.coverageMin !== undefined) cfg.coverage_min = flags.coverageMin;
  if (flags.dupMax !== undefined) cfg.dup_max = flags.dupMax;
  if (flags.critical?.length) cfg.critical = [...new Set([...(cfg.critical || []), ...flags.critical])];
  cfg.source = baseText ? "base" : headText ? "head" : "defaults";
  return { cfg, warnings };
}

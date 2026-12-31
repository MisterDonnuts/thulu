
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";

import { tryJSON } from "./util.js";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function loadProfile({ flag, env = process.env, root, resolvePath = (p) => p }) {
  const raw = flag || env.THULU_GATES_PROFILE || "";
  const out = { profile: null, path: null, entry: null, baseBranch: null, warnings: [] };
  if (!raw) return out;
  const path = resolvePath(raw);
  out.path = path;
  if (!existsSync(path)) {
    out.warnings.push({ key: "profile_missing", vars: { path } });
    return out;
  }
  let doc;
  try {
    doc = tryJSON(readFileSync(path, "utf8"));
  } catch {
    doc = undefined;
  }
  if (!isObject(doc)) {
    out.warnings.push({ key: "profile_unparsable", vars: { path } });
    return out;
  }
  if (isObject(doc.projects)) {
    const name = basename(root);
    const names = Object.keys(doc.projects);
    const pick = Object.hasOwn(doc.projects, name) ? name : names.length === 1 ? names[0] : null;
    if (pick === null) {
      if (names.length) out.warnings.push({ key: "profile_no_entry", vars: { path, name, names: names.join(", ") } });
      return out;
    }
    if (!isObject(doc.projects[pick])) {
      out.warnings.push({ key: "profile_unparsable", vars: { path } });
      return out;
    }
    out.entry = pick;
    const { base_branch: base, ...profile } = doc.projects[pick];
    if (pick === name && typeof base === "string" && base) out.baseBranch = base;
    if (base === undefined || Object.keys(profile).length) out.profile = profile;
  } else {
    out.profile = { ...doc };
    delete out.profile.schema;
    delete out.profile.projects;
  }
  return out;
}

export function acceptedChecks(value, checkIds) {
  const accepted = {};
  const warnings = [];
  if (value === undefined || value === null) return { accepted, warnings };
  if (!isObject(value)) {
    warnings.push({ key: "accept_not_object", vars: {} });
    return { accepted, warnings };
  }
  for (const [id, reason] of Object.entries(value)) {
    if (!checkIds.includes(id)) {
      warnings.push({ key: "accept_unknown_check", vars: { id, ids: checkIds.join(", ") } });
      continue;
    }
    const why = typeof reason === "string" ? reason.trim() : "";
    if (!why) {
      warnings.push({ key: "accept_no_reason", vars: { id } });
      continue;
    }
    accepted[id] = why;
  }
  return { accepted, warnings };
}

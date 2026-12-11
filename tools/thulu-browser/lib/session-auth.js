// browser_run_script runs caller JS in this process, so every POST /messages must present the
// session's key: the session id is not a credential.

import { timingSafeEqual } from "node:crypto";

import { t } from "../i18n.js";

export function sameKey(a, b) {
  if (!a || !b) return false;
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * @param {{key: string, catalog: boolean, requiredKey?: string, catalogOnly?: boolean}} hs
 * @returns {{ok: true, key: string, listOnly: boolean} | {ok: false, status: number, error: string}}
 */
export function admitHandshake({ key, catalog, requiredKey = "", catalogOnly = false }) {
  if (catalogOnly) {
    if (catalog) return { ok: true, key: "", listOnly: true };
    return { ok: false, status: 403, error: t("errors.handshake_catalog_only") };
  }
  if (requiredKey) {
    if (sameKey(key, requiredKey)) return { ok: true, key, listOnly: false };
    return { ok: false, status: 401, error: t("errors.handshake_wrong_run_key") };
  }
  if (key) return { ok: true, key, listOnly: false };
  if (catalog) return { ok: true, key: "", listOnly: true };
  return { ok: false, status: 401, error: t("errors.handshake_no_key") };
}

// A list-only session has nothing to impersonate, so it accepts any caller.
export function admitMessage(sessionKey, key) {
  if (!sessionKey) return true;
  return sameKey(sessionKey, key);
}

/**
 * The tools a session may see and call: `requested` (?tools=, written by the caller) can narrow
 * `granted` (MCP_ALLOWED_TOOLS, set by the daemon from the stage) but never widen it.
 *
 * @param {string[] | null} requested
 * @param {string[] | null} granted
 * @returns {string[] | null} null means every tool
 */
export function grantedTools(requested, granted) {
  if (!granted) return requested;
  if (!requested) return granted;
  return requested.filter((name) => granted.includes(name));
}

/**
 * @param {{key: string, requiredKey?: string, catalogOnly?: boolean, open?: number, maxViewers?: number}} req
 *   open: the streams this key already has open
 * @returns {{ok: true, key: string} | {ok: false, status: number, error: string}}
 */
export function admitLive({ key, requiredKey = "", catalogOnly = false, open = 0, maxViewers = 4 }) {
  if (catalogOnly) return { ok: false, status: 403, error: t("errors.live_catalog_only") };
  if (!key) return { ok: false, status: 401, error: t("errors.live_no_key") };
  if (requiredKey && !sameKey(key, requiredKey)) return { ok: false, status: 401, error: t("errors.live_wrong_key") };
  if (open >= maxViewers) return { ok: false, status: 429, error: t("errors.live_too_many", { max: maxViewers }) };
  return { ok: true, key };
}


import { timingSafeEqual } from "node:crypto";

import { t } from "../i18n.js";

export function sameKey(a, b) {
  if (!a || !b) return false;
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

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

export function admitMessage(sessionKey, key) {
  if (!sessionKey) return true;
  return sameKey(sessionKey, key);
}

export function grantedTools(requested, granted) {
  if (!granted) return requested;
  if (!requested) return granted;
  return requested.filter((name) => granted.includes(name));
}

export function admitLive({ key, requiredKey = "", catalogOnly = false, open = 0, maxViewers = 4 }) {
  if (catalogOnly) return { ok: false, status: 403, error: t("errors.live_catalog_only") };
  if (!key) return { ok: false, status: 401, error: t("errors.live_no_key") };
  if (requiredKey && !sameKey(key, requiredKey)) return { ok: false, status: 401, error: t("errors.live_wrong_key") };
  if (open >= maxViewers) return { ok: false, status: 429, error: t("errors.live_too_many", { max: maxViewers }) };
  return { ok: true, key };
}

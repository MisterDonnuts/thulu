// Test accounts for Nuevo caso. There is no account credential yet: an account is a set of the
// environment's secret names, from an account request of the project or from the names themselves.

import { t } from "../../i18n";
import type { AccountRequest } from "../tests-api";

export interface AccountOption {
  // Stable within one environment: "" for no account, "r:<label>" for a request, "g:<prefix>" for a group.
  id: string;
  label: string;
  secrets: string[];
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

// QA_EMAIL → QA; a name without "_" is its own group.
export function secretPrefix(name: string): string {
  const i = name.lastIndexOf("_");
  return i > 0 ? name.slice(0, i) : name;
}

// "Sin cuenta", then the project's account requests enabled on the environment, then the rest of
// the environment's secrets grouped by prefix. A group equal to a request is not repeated.
export function accountOptions(
  env: { id: string; secret_names: string[] | null },
  requests: readonly AccountRequest[],
): AccountOption[] {
  const out: AccountOption[] = [
    { id: "", label: t("tests.new.prescreen.no_account"), secrets: [] },
  ];
  const names = env.secret_names ?? [];
  const have = new Set(names);
  const seen = new Set<string>();
  for (const r of requests) {
    if (!r.enabled_on.includes(env.id)) continue;
    const secrets = r.secrets.filter((s) => have.has(s));
    if (!secrets.length || seen.has(r.label)) continue;
    seen.add(r.label);
    out.push({ id: `r:${r.label}`, label: r.label, secrets });
  }
  const groups = new Map<string, string[]>();
  for (const name of names) {
    const p = secretPrefix(name);
    groups.set(p, [...(groups.get(p) ?? []), name]);
  }
  for (const [prefix, secrets] of groups) {
    if (out.some((o) => sameSet(o.secrets, secrets))) continue;
    out.push({ id: `g:${prefix}`, label: prefix, secrets });
  }
  return out;
}

// The first option with secrets, else "Sin cuenta".
export function defaultAccount(options: readonly AccountOption[]): AccountOption {
  return options.find((o) => o.secrets.length > 0) ?? options[0];
}

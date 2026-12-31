import { t } from "../../i18n";
import type { AccountRequest } from "../tests-api";

export interface AccountOption {
  id: string;
  label: string;
  secrets: string[];
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

export function secretPrefix(name: string): string {
  const i = name.lastIndexOf("_");
  return i > 0 ? name.slice(0, i) : name;
}

export const linkedOptionId = (accountId: string): string => `a:${accountId}`;

export function accountOptions(
  env: {
    id: string;
    secret_names: string[] | null;
    accounts?: Array<{ id: string; name: string; secret_names: string[] }>;
  },
  requests: readonly AccountRequest[],
): AccountOption[] {
  const out: AccountOption[] = [
    { id: "", label: t("tests.new.prescreen.no_account"), secrets: [] },
  ];
  const names = env.secret_names ?? [];
  const have = new Set(names);
  const fromAccounts = new Set<string>();
  for (const a of env.accounts ?? []) {
    out.push({ id: linkedOptionId(a.id), label: a.name, secrets: [...a.secret_names] });
    a.secret_names.forEach((n) => fromAccounts.add(n));
  }
  const seen = new Set<string>();
  for (const r of requests) {
    if (!r.enabled_on.includes(env.id)) continue;
    const secrets = r.secrets.filter((s) => have.has(s));
    if (!secrets.length || seen.has(r.label)) continue;
    if (out.some((o) => sameSet(o.secrets, secrets))) continue;
    seen.add(r.label);
    out.push({ id: `r:${r.label}`, label: r.label, secrets });
  }
  const groups = new Map<string, string[]>();
  for (const name of names) {
    if (fromAccounts.has(name)) continue;
    const p = secretPrefix(name);
    groups.set(p, [...(groups.get(p) ?? []), name]);
  }
  for (const [prefix, secrets] of groups) {
    if (out.some((o) => sameSet(o.secrets, secrets))) continue;
    out.push({ id: `g:${prefix}`, label: prefix, secrets });
  }
  return out;
}

export function defaultAccount(options: readonly AccountOption[]): AccountOption {
  return options.find((o) => o.secrets.length > 0) ?? options[0];
}

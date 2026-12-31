import { t } from "../i18n";
import { keepOrder } from "./agent-editor";

export interface Choice {
  value: string;
  label: string;
}

export function withSaved<T extends Choice>(
  choices: T[],
  saved: string,
  name = "",
): Array<T | Choice> {
  if (!saved || choices.some((c) => c.value === saved)) return choices;
  return [
    ...choices,
    { value: saved, label: name || t("lib.keep_unseen.saved", { value: saved }) },
  ];
}

function sorted<V>(map: Record<string, V>): Record<string, V> {
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function onlyKeys<V>(map: Record<string, V> | undefined, keys: string[]): Record<string, V> {
  return Object.fromEntries(Object.entries(map ?? {}).filter(([k]) => keys.includes(k)));
}

export function keepUnseenValues<V>(
  stored: Record<string, V> | undefined,
  shown: Record<string, V | undefined>,
): Record<string, V> {
  const out: Record<string, V> = {};
  for (const [key, v] of Object.entries({ ...stored, ...shown })) if (v !== undefined) out[key] = v;
  return sorted(out);
}

export interface ShownGrant {
  stage: string;
  name: string;
  on: boolean;
}

export function keepUnseenGrants(
  stored: Record<string, string[]> | undefined,
  shown: ShownGrant[],
  gone: string[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const stage of new Set([...Object.keys(stored ?? {}), ...shown.map((g) => g.stage)])) {
    if (gone.includes(stage)) continue;
    const here = shown.filter((g) => g.stage === stage);
    const had = stored?.[stage] ?? [];
    const unseen = had.filter((name) => !here.some((g) => g.name === name));
    const names = keepOrder(had, [...here.filter((g) => g.on).map((g) => g.name), ...unseen]);
    if (names.length) out[stage] = names;
  }
  return sorted(out);
}

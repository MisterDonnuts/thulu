export type SkillKind = "own" | "system" | "deleted";

const NAMED: readonly SkillKind[] = ["system", "deleted"];

export function skillLink(name?: string, kind: SkillKind = "own"): string {
  if (!name) return "/skills/";
  const q = `?skill=${encodeURIComponent(name)}`;
  return `/skills/${q}${kind === "own" ? "" : `&kind=${kind}`}`;
}

export function parseSkillLink(search: string): { name: string; kind: SkillKind } | undefined {
  const q = new URLSearchParams(search);
  const name = q.get("skill")?.trim();
  if (!name) return undefined;
  return { name, kind: NAMED.find((k) => k === q.get("kind")) ?? "own" };
}

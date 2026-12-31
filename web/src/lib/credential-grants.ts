import type { Grant } from "./credentials";

export interface GrantTarget {
  type: "project" | "environment" | "workspace";
  id: string;
  label: string;
  isProduction?: boolean;
  name?: string;
}

const same = (g: Grant, target: GrantTarget) =>
  g.subject_type === target.type && (g.subject_id ?? "") === target.id;

// Saving replaces the whole list: a grant whose target did not load must stay in it, or it is revoked.
export function grantOptions(targets: GrantTarget[], granted: Grant[]): GrantTarget[] {
  const unknown = granted.filter((g) => !targets.some((x) => same(g, x)));
  return [
    ...targets,
    ...unknown.map((g) => ({
      type: g.subject_type,
      id: g.subject_id ?? "",
      label: g.subject_id ?? "?",
    })),
  ];
}

export function isGranted(target: GrantTarget, granted: Grant[]): boolean {
  return granted.some((g) => same(g, target));
}

export function toGrant(target: GrantTarget): Grant {
  return target.type === "workspace"
    ? { subject_type: "workspace" }
    : { subject_type: target.type, subject_id: target.id };
}

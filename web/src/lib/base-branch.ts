import type { PickerItem } from "./ui/picker";
import { esc } from "./ui/dom";
import { icoSvg } from "./ui/icon";
import { propRowHTML } from "./ui/prop";
import { t } from "../i18n";

export interface BaseProject {
  id: string;
  name: string;
  default_branch: string;
  runner_id?: string;
  source?: string;
}

export interface BaseTask {
  project_ids?: string[] | null;
  base_branches?: Record<string, string> | null;
  worktree_paths?: Record<string, string> | null;
  pr_urls?: Record<string, string> | null;
  merge_shas?: Record<string, string> | null;
  branch_name?: string;
  parent_id?: string;
}

export function baseBranchOf(task: BaseTask | null, project: BaseProject | undefined): string {
  if (!project) return "main";
  return task?.base_branches?.[project.id] ?? project.default_branch;
}

export const codeOnRunner = (p: BaseProject): boolean => p.source === "runner";

export function baseIsLocked(task: BaseTask, project: BaseProject): boolean {
  return (
    !!task.parent_id ||
    !!task.worktree_paths?.[project.id] ||
    (!!task.pr_urls?.[project.id] && !task.merge_shas?.[project.id]) ||
    (codeOnRunner(project) && !!task.branch_name)
  );
}

export function taskBaseProjects<P extends BaseProject>(task: BaseTask, projects: P[]): P[] {
  return (task.project_ids ?? [])
    .map((id) => projects.find((p) => p.id === id))
    .filter((p): p is P => Boolean(p));
}

export function baseValueHTML(task: BaseTask, projects: BaseProject[]): string {
  return projects
    .map((p) => {
      const branch = `<code>${esc(baseBranchOf(task, p))}</code>`;
      return `<span>${projects.length > 1 ? `${esc(p.name)}: ` : ""}${branch}</span>`;
    })
    .join("");
}

export function baseRowsHTML(projects: BaseProject[], chosen: ReadonlyMap<string, string>): string {
  return projects
    .map((p) => {
      const branch = chosen.get(p.id) ?? p.default_branch;
      return propRowHTML({
        name: p.id,
        label: p.name,
        icon: "i-branch",
        valueHTML: `<code>${esc(branch)}</code>${icoSvg("chevron-down", { size: "sm" })}`,
        edit: t("lib.base_branch.change", { project: p.name, branch }),
      });
    })
    .join("");
}

const SHOWN = 50;

export function branchItems(
  branches: string[],
  o: { default: string; current: string; query: string },
): PickerItem[] {
  const q = o.query.trim().toLowerCase();
  const names = [...new Set([o.default, o.current, ...branches])].filter(Boolean);
  return names
    .filter((b) => b.toLowerCase().includes(q))
    .slice(0, SHOWN)
    .map((b) => ({
      value: b,
      label: b,
      hint: b === o.default ? t("lib.base_branch.default") : undefined,
      selected: b === o.current,
    }));
}

export function typedBranchLabel(query: string, items: PickerItem[]): string | null {
  const name = query.trim();
  if (!name || /\s/.test(name) || items.some((i) => i.value === name)) return null;
  return t("lib.base_branch.use", { branch: name });
}

export function chosenBases(
  projects: BaseProject[],
  chosen: ReadonlyMap<string, string>,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const p of projects) {
    const branch = chosen.get(p.id);
    if (branch && branch !== p.default_branch) out[p.id] = branch;
  }
  return Object.keys(out).length ? out : undefined;
}

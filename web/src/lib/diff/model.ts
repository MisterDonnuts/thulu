// Mirrors GET /tasks/{id}/diff (internal/api/handle_task_diff.go).

import { t } from "../../i18n";

export interface DiffFile {
  path: string;
  // "A" | "M" | "D" | "T" (a type change)
  status: string;
  added: number;
  deleted: number;
  blob: string;
  binary: boolean;
  old_size: number;
  new_size: number;
  generated: boolean;
  locked: boolean;
  locked_stage?: string;
  locked_changed: boolean;
  truncated?: boolean;
  // "" | "binary" | "generated" | "deleted" | "too_large" | "budget" | "on_machine"
  omitted?: string;
  shown_lines?: number;
  patch?: string;
}

export interface DiffError {
  error: string;
  code: string;
}

export interface DiffProject {
  project_id: string;
  name: string;
  base: { branch: string; sha: string };
  head: { branch: string; sha: string; at: string | null };
  on_runner: boolean;
  from: { approval_id: string; sha: string } | null;
  from_missing: boolean;
  from_rebased: boolean;
  commits: number;
  added: number;
  deleted: number;
  truncated?: boolean;
  error: DiffError | null;
  files: DiffFile[];
  snapshot?: DiffSnapshot | null;
  from_unavailable?: boolean;
  can_edit_project?: boolean;
  runner?: string;
}

export interface DiffSnapshot {
  at: string;
  commit: string;
  latest?: string;
}

export interface DiffMine {
  approval_id: string;
  label: string;
  decided_at: string | null;
  files: number;
  rebased: boolean;
}

export interface DiffResponse {
  projects: DiffProject[];
  mine?: DiffMine | null;
}

export interface TreeDir {
  name: string;
  dirs: Map<string, TreeDir>;
  files: DiffFile[];
  added: number;
  deleted: number;
}

function newDir(name: string): TreeDir {
  return { name, dirs: new Map(), files: [], added: 0, deleted: 0 };
}

export function buildTree(files: DiffFile[]): TreeDir {
  const root = newDir("");
  for (const f of files) {
    const parts = f.path.split("/");
    let n = root;
    n.added += f.added;
    n.deleted += f.deleted;
    for (const p of parts.slice(0, -1)) {
      let next = n.dirs.get(p);
      if (!next) {
        next = newDir(p);
        n.dirs.set(p, next);
      }
      n = next;
      n.added += f.added;
      n.deleted += f.deleted;
    }
    n.files.push(f);
  }
  const squash = (n: TreeDir) => {
    for (const [k, d] of [...n.dirs]) {
      let cur = d;
      while (cur.files.length === 0 && cur.dirs.size === 1) {
        const [only] = cur.dirs.values();
        cur = { ...only, name: `${cur.name}/${only.name}` };
      }
      n.dirs.delete(k);
      n.dirs.set(cur.name, cur);
      squash(cur);
    }
  };
  squash(root);
  return root;
}

const byName = (a: TreeDir, b: TreeDir) => a.name.localeCompare(b.name);
const byPath = (a: DiffFile, b: DiffFile) => a.path.localeCompare(b.path);

export function sortedDirs(n: TreeDir): TreeDir[] {
  return [...n.dirs.values()].sort(byName);
}

export function sortedFiles(n: TreeDir): DiffFile[] {
  return [...n.files].sort(byPath);
}

export function orderedFiles(root: TreeDir): DiffFile[] {
  const out: DiffFile[] = [];
  const walk = (n: TreeDir) => {
    for (const d of sortedDirs(n)) walk(d);
    for (const f of sortedFiles(n)) out.push(f);
  };
  walk(root);
  return out;
}

export function foldedByDefault(f: DiffFile): boolean {
  if (f.locked_changed) return false;
  return f.locked || f.generated || f.status === "D" || f.binary || !!f.omitted;
}

export function patchRows(patch: string): number {
  let rows = 0;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      inHunk = true;
      rows++;
    } else if (inHunk && (line[0] === " " || line[0] === "+" || line[0] === "-")) rows++;
  }
  return rows;
}

// --diffs-line-height in task-diff.css.
export const DIFF_ROW_PX = 19;

export type SparkBox = "a" | "d" | "";

export function sparkBoxes(added: number, deleted: number): SparkBox[] {
  const total = added + deleted || 1;
  const a = Math.round((added / total) * 5);
  const d = Math.min(5 - a, Math.round((deleted / total) * 5));
  return [
    ...Array<SparkBox>(a).fill("a"),
    ...Array<SparkBox>(d).fill("d"),
    ...Array<SparkBox>(5 - a - d).fill(""),
  ];
}

export const DIFF_PREF = "task.diff";

export type DiffStyle = "unified" | "split";

// Must match taskDiffPref in internal/api/handle_preferences.go.
export interface DiffPref {
  style: DiffStyle;
}

export function parseDiffPref(v: unknown): DiffPref {
  const style = (v as { style?: unknown } | null | undefined)?.style;
  return { style: style === "split" ? "split" : "unified" };
}

export interface ModeStyle {
  style: DiffStyle;
  expanded: boolean;
}

export function styleForMode(cur: ModeStyle | null, expanded: boolean, pref: DiffStyle): ModeStyle {
  if (cur?.expanded === expanded) return cur;
  return { style: expanded ? pref : "unified", expanded };
}

export function diffErrorText(code: string, project: string, runner = ""): string {
  switch (code) {
    case "api.diff.errors.snapshot_pending":
      return t("tasks.diff.notices.snapshot_pending", { project });
    case "api.diff.errors.runner_outdated":
      return t("tasks.diff.notices.runner_outdated", { project, runner });
    case "api.diff.errors.no_default_commit":
      return t("tasks.diff.notices.no_default_commit", { project });
    case "api.diff.errors.code_on_runner":
      return t("tasks.diff.notices.code_on_runner", { project });
    case "api.diff.errors.repo_missing":
      return t("tasks.diff.notices.repo_missing", { project });
    case "api.diff.errors.busy":
      return t("tasks.diff.notices.busy");
  }
  return t("tasks.diff.notices.git_failed", { project });
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function totalFiles(r: DiffResponse | null | undefined): number {
  return (r?.projects ?? []).reduce((n, p) => n + p.files.length, 0);
}

export function changesTabName(n: number): string {
  return n > 0 ? t("tasks.diff.tab_aria", { count: n }) : t("tasks.diff.tab");
}

export function defaultProject(r: DiffResponse): string {
  const p = r.projects.find((x) => !x.error && x.files.length > 0) ?? r.projects.at(0);
  return p?.project_id ?? "";
}

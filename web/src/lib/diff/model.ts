// The Cambios tab's data: what GET /tasks/{id}/diff answers (internal/api/handle_task_diff.go)
// and the pure helpers the view builds on.

import { t } from "../../i18n";

export interface DiffFile {
  path: string;
  // "A" | "M" | "D" | "T" (a type change)
  status: string;
  added: number;
  deleted: number;
  // The blob at head, "" when deleted: the "Visto" key.
  blob: string;
  binary: boolean;
  old_size: number;
  new_size: number;
  generated: boolean;
  locked: boolean;
  locked_stage?: string;
  locked_changed: boolean;
  // Full and path mode only.
  truncated?: boolean;
  // "" | "binary" | "generated" | "deleted" | "too_large" | "budget", and "on_machine" for a file
  // of a runner project whose patch stayed on the machine (too big to send).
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
  // A project whose code lives on a runner machine: the diff that machine sent when a run ended.
  snapshot?: DiffSnapshot | null;
  // "Desde tu aprobación" asked for a range the machine never sent.
  from_unavailable?: boolean;
  // The caller may change the project's settings (the notice links to them).
  can_edit_project?: boolean;
  // The machine's name, for runner_outdated.
  runner?: string;
}

export interface DiffSnapshot {
  // When the run ended and the commit it left.
  at: string;
  commit: string;
  // The task's last known commit when a later run left another one.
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
  // Stat mode only: the caller's own latest approval, or null.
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

// The folders of the files with +/- summed per folder; a folder with a single subfolder and no
// files of its own joins it on one row (src/app/auth-callback).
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

// The tree's order, folders first: the order of the file cards.
export function orderedFiles(root: TreeDir): DiffFile[] {
  const out: DiffFile[] = [];
  const walk = (n: TreeDir) => {
    for (const d of sortedDirs(n)) walk(d);
    for (const f of sortedFiles(n)) out.push(f);
  };
  walk(root);
  return out;
}

// What "Toda la rama" opens folded: locked tests, generated files, whole deletions, binaries and
// files with no patch. A locked test that changed after the lock stays open: it is the file the
// pending approval is about.
export function foldedByDefault(f: DiffFile): boolean {
  if (f.locked_changed) return false;
  return f.locked || f.generated || f.status === "D" || f.binary || !!f.omitted;
}

// The rows a unified rendering of the patch takes: one per context, added or deleted line and one
// per hunk separator. task-tab.ts reserves that height before the file paints.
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

// Five boxes in the proportion of added to deleted lines, like GitHub's.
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

// The style the tab shows and the drawer mode it was chosen for.
export interface ModeStyle {
  style: DiffStyle;
  expanded: boolean;
}

// The drawer shows unified and the expanded drawer the person's last choice (pref). A style picked
// in the tab lasts until the drawer changes mode; then the mode's own style applies again.
export function styleForMode(cur: ModeStyle | null, expanded: boolean, pref: DiffStyle): ModeStyle {
  if (cur?.expanded === expanded) return cur;
  return { style: expanded ? pref : "unified", expanded };
}

// A project's error, in the tab's words: one sentence per code the daemon sends
// (api.diff.errors.*). branch_missing has its own notice with a title (view.ts).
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

// Short SHAs as the tab prints them.
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function totalFiles(r: DiffResponse | null | undefined): number {
  return (r?.projects ?? []).reduce((n, p) => n + p.files.length, 0);
}

// The tab's accessible name: "Changes" alone at zero, with the count above it.
export function changesTabName(n: number): string {
  return n > 0 ? t("tasks.diff.tab_aria", { count: n }) : t("tasks.diff.tab");
}

// The project the tab opens on: the first with files, else the first.
export function defaultProject(r: DiffResponse): string {
  const p = r.projects.find((x) => !x.error && x.files.length > 0) ?? r.projects.at(0);
  return p?.project_id ?? "";
}

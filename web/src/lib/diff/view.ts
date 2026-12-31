import { locale, SLOT, t, tParts } from "../../i18n";
import { fmtBytes } from "../health";
import { fmtClock, fmtDayClock } from "../time";
import {
  badgeHTML,
  buttonHTML,
  calloutHTML,
  checkHTML,
  chipHTML,
  deltaHTML,
  esc,
  fileCardHTML,
  fileCardLoadingHTML,
  fileCardSkeletonHTML,
  fileCardStripHTML,
  fileLegendHTML,
  fileTreeHTML,
  fileTreeRowsHTML,
  icoSvg,
  noteHTML,
  paneBarHTML,
  searchHTML,
  segmentedHTML,
  skeletonHTML,
  type FileChange,
  type FileTreeRow,
} from "../ui";
import {
  DIFF_ROW_PX,
  diffErrorText,
  patchRows,
  shortSha,
  sortedDirs,
  sortedFiles,
  sparkBoxes,
  type DiffFile,
  type DiffMine,
  type DiffProject,
  type DiffStyle,
  type TreeDir,
} from "./model";

export type DiffRange = "all" | "since";

const numFmt = new Intl.NumberFormat(locale, { useGrouping: "always" });
export function num(n: number, lang?: string): string {
  return lang ? new Intl.NumberFormat(lang, { useGrouping: "always" }).format(n) : numFmt.format(n);
}

const DELTA_BOX = { a: "added", d: "deleted", "": "none" } as const;

function countTexts(added: number, deleted: number, hideZero = false) {
  return {
    added: hideZero && !added ? "" : `+${num(added)}`,
    deleted: hideZero && !deleted ? "" : `−${num(deleted)}`,
  };
}

function codeHTML(text: string): string {
  return `<code class="code-inline">${esc(text)}</code>`;
}

function partsHTML(
  key: string,
  params: Record<string, string | number>,
  slots: Record<string, string>,
): string {
  const marked: Record<string, string | number> = { ...params };
  for (const k of Object.keys(slots)) marked[k] = SLOT;
  const parts = tParts(key, marked);
  return parts.map((p, i) => (i % 2 ? (slots[p] ?? "") : esc(p))).join("");
}

export function projectChipsHTML(
  projects: DiffProject[],
  selected: string,
  rangeHTML: string,
): string {
  const chips =
    projects.length > 1 || rangeHTML
      ? projects
          .map((p) => {
            const clean = !p.error && p.files.length === 0;
            const count = p.error ? "—" : clean ? t("tasks.diff.project_clean") : p.files.length;
            return chipHTML({
              label: p.name,
              count,
              size: "md",
              pressed: p.project_id === selected,
              attrs: { "data-df-project": p.project_id },
            });
          })
          .join("")
      : "";
  if (!chips && !rangeHTML) return "";
  return `<div class="df-projs" role="group" aria-label="${esc(t("tasks.diff.projects_label"))}">${chips}${rangeHTML}</div>`;
}

export function rangeHTML(range: DiffRange, mine: DiffMine | null | undefined): string {
  if (!mine) return "";
  return segmentedHTML(
    "df-range",
    [
      { value: "all", label: t("tasks.diff.range.all") },
      {
        value: "since",
        label: t("tasks.diff.range.since"),
        count: mine.files,
        countTone: "warn",
      },
    ],
    range,
    { size: "sm", label: t("tasks.diff.range.label"), cls: "df-range" },
  );
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function whenText(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return sameDay(d, now) ? t("tasks.diff.since.today", { time: fmtClock(iso) }) : fmtDayClock(iso);
}

export function lockedSinceText(files: number, locked: number): string {
  if (!locked) return "";
  if (files === 1) return t("tasks.diff.since.locked_one_of_one");
  if (locked === 1) return t("tasks.diff.since.locked_one");
  return t("tasks.diff.since.locked_many", { count: locked });
}

export function sinceBannerHTML(
  mine: DiffMine,
  sha: string,
  files: DiffFile[],
  now = new Date(),
): string {
  const locked = files.filter((f) => f.locked).length;
  const main = partsHTML(
    "tasks.diff.since.banner",
    { count: files.length, when: whenText(mine.decided_at, now) },
    {
      label: `<strong>${esc(mine.label)}</strong>`,
      sha: codeHTML(shortSha(sha)),
    },
  );
  const warn = lockedSinceText(files.length, locked);
  return calloutHTML({
    tone: "accent",
    icon: "clock",
    bodyHTML: main + (warn ? ` <span class="text-warn">${esc(warn)}</span>` : ""),
    cls: "df-notice",
  });
}

export interface NoticeContext {
  others: string[];
  range: DiffRange;
  mineLabel: string;
}

export function projectNoticeHTML(p: DiffProject, ctx: NoticeContext): string {
  const branch = p.head.branch;
  if (p.error?.code === "api.diff.errors.branch_missing") {
    const body = p.on_runner
      ? `<p>${partsHTML("tasks.diff.notices.branch_missing_runner", {}, { branch: codeHTML(branch) })}</p>` +
        `<p>${partsHTML(
          "tasks.diff.notices.branch_missing_runner_hint",
          {},
          {
            activity: buttonHTML({
              label: t("tasks.diff.notices.see_activity"),
              variant: "link",
              attrs: { "data-df-activity": "" },
            }),
          },
        )}</p>`
      : `<p>${partsHTML("tasks.diff.notices.branch_missing", {}, { branch: codeHTML(branch) })}</p>`;
    return calloutHTML({
      tone: "warn",
      icon: "warn",
      title: t("tasks.diff.notices.branch_missing_title"),
      bodyHTML: body,
      cls: "df-notice",
    });
  }
  if (p.error?.code === "api.diff.errors.snapshots_off") {
    const actions = p.can_edit_project
      ? buttonHTML({
          label: t("tasks.diff.notices.snapshots_off_open"),
          icon: "settings",
          href: `/project/?id=${encodeURIComponent(p.project_id)}#show-changes`,
        })
      : "";
    return calloutHTML({
      tone: "info",
      icon: "monitor",
      title: t("tasks.diff.notices.snapshots_off_title"),
      body: t("tasks.diff.notices.snapshots_off", { project: p.name }),
      actionsHTML: actions || undefined,
      cls: "df-notice",
    });
  }
  if (
    p.error?.code === "api.diff.errors.snapshot_pending" ||
    p.error?.code === "api.diff.errors.runner_outdated"
  ) {
    const pending = p.error.code === "api.diff.errors.snapshot_pending";
    return calloutHTML({
      tone: pending ? "info" : "warn",
      icon: pending ? "clock" : "warn",
      title: pending
        ? t("tasks.diff.notices.snapshot_pending_title")
        : t("tasks.diff.notices.runner_outdated_title", { runner: p.runner ?? "" }),
      body: diffErrorText(p.error.code, p.name, p.runner ?? ""),
      cls: "df-notice",
    });
  }
  if (p.error) {
    return calloutHTML({
      tone: "warn",
      icon: "warn",
      body: diffErrorText(p.error.code, p.name),
      cls: "df-notice",
    });
  }
  if (ctx.range === "since") {
    return calloutHTML({
      tone: "info",
      icon: "check",
      body: t("tasks.diff.notices.no_changes_since", { label: ctx.mineLabel }),
      cls: "df-notice",
    });
  }
  const base = p.base.branch;
  if (ctx.others.length) {
    return calloutHTML({
      tone: "info",
      icon: "branch",
      title: t("tasks.diff.project_clean_title", { project: p.name }),
      bodyHTML: partsHTML(
        "tasks.diff.project_clean_body",
        { others: ctx.others.join(", ") },
        { branch: codeHTML(branch), base: codeHTML(base) },
      ),
      cls: "df-notice",
    });
  }
  return calloutHTML({
    tone: "info",
    icon: "branch",
    title: t("tasks.diff.notices.no_changes_title"),
    bodyHTML: partsHTML(
      "tasks.diff.notices.no_changes",
      {},
      { branch: codeHTML(branch), base: codeHTML(base) },
    ),
    cls: "df-notice",
  });
}

export function rangeNoticesHTML(p: DiffProject, range: DiffRange): string {
  if (range !== "since") return "";
  let out = "";
  if (p.from_missing)
    out += calloutHTML({
      tone: "warn",
      icon: "warn",
      body: p.from_unavailable
        ? t("tasks.diff.notices.from_unavailable", { project: p.name })
        : t("tasks.diff.notices.from_missing", { project: p.name }),
      cls: "df-notice",
    });
  if (p.from_rebased)
    out += calloutHTML({
      tone: "warn",
      icon: "warn",
      body: t("tasks.diff.notices.rebased", { base: p.base.branch }),
      cls: "df-notice",
    });
  return out;
}

export function snapshotHTML(p: DiffProject, now = new Date()): string {
  const s = p.snapshot;
  if (!s || p.error) return "";
  const d = new Date(s.at);
  const commit = shortSha(s.commit);
  const line = isNaN(d.getTime())
    ? t("tasks.diff.snapshot.line_undated", { commit })
    : sameDay(d, now)
      ? t("tasks.diff.snapshot.line_today", { time: fmtClock(s.at), commit })
      : t("tasks.diff.snapshot.line_day", { when: fmtDayClock(s.at), commit });
  let out = noteHTML({
    html: `${icoSvg("monitor", { size: "sm" })} ${esc(line)}`,
    cls: "df-notice",
  });
  if (s.latest && s.latest !== s.commit)
    out += calloutHTML({
      tone: "warn",
      icon: "clock",
      body: t("tasks.diff.snapshot.stale", { latest: shortSha(s.latest) }),
      cls: "df-notice",
    });
  return out;
}

export function loadFailedHTML(message: string): string {
  return calloutHTML({
    tone: "danger",
    icon: "warn",
    body: t("tasks.diff.notices.load_failed", { error: message }),
    actionsHTML: buttonHTML({
      label: t("tasks.diff.notices.retry"),
      icon: "refresh",
      attrs: { "data-df-retry": "" },
    }),
    cls: "df-notice",
  });
}

export interface BarOptions {
  style: DiffStyle;
  phone: boolean;
  anyOpen: boolean;
}

export function summaryBarHTML(p: DiffProject, files: DiffFile[], o: BarOptions): string {
  const added = files.reduce((n, f) => n + f.added, 0);
  const deleted = files.reduce((n, f) => n + f.deleted, 0);
  const left = p.from ? shortSha(p.from.sha) : p.base.branch;
  const refs = noteHTML({
    tag: "span",
    html:
      `${icoSvg("branch", { size: "sm" })} ${codeHTML(left)} … ${codeHTML(shortSha(p.head.sha))}` +
      ` · ${esc(t("tasks.diff.commits", { count: p.commits }))}`,
  });
  const style = o.phone
    ? ""
    : segmentedHTML(
        "df-style",
        [
          { value: "unified", label: t("tasks.diff.style.unified") },
          { value: "split", label: t("tasks.diff.style.split") },
        ],
        o.style,
        { size: "sm", label: t("tasks.diff.style.label") },
      );
  const foldLabel = o.anyOpen ? t("tasks.diff.fold_all") : t("tasks.diff.unfold_all");
  const fold = buttonHTML({
    label: foldLabel,
    iconOnly: true,
    icon: "chevrons-v",
    size: "sm",
    attrs: { "data-df-foldall": "", "aria-pressed": String(!o.anyOpen) },
  });
  const boxes = sparkBoxes(added, deleted).map((b) => DELTA_BOX[b]);
  return paneBarHTML({
    title: t("tasks.diff.files", { count: files.length }),
    html: deltaHTML({ ...countTexts(added, deleted), size: "md", boxes }) + refs,
    endHTML: style + fold,
    cls: "df-bar",
  });
}

export interface TreeOptions {
  filter: string;
  closedDirs: ReadonlySet<string>;
  isSeen: (f: DiffFile) => boolean;
  cur: string;
}

function fileChange(status: string): FileChange {
  return status === "A" || status === "D" ? status : "M";
}

export function treeHTML(root: TreeDir, o: TreeOptions): string {
  const q = o.filter.trim().toLowerCase();
  const hit = (f: DiffFile) => !q || f.path.toLowerCase().includes(q);
  const any = (d: TreeDir): boolean => d.files.some(hit) || [...d.dirs.values()].some(any);
  const sums = (d: TreeDir): { added: number; deleted: number } => {
    if (!q) return { added: d.added, deleted: d.deleted };
    let added = 0;
    let deleted = 0;
    for (const f of d.files.filter(hit)) {
      added += f.added;
      deleted += f.deleted;
    }
    for (const sub of d.dirs.values()) {
      const s = sums(sub);
      added += s.added;
      deleted += s.deleted;
    }
    return { added, deleted };
  };
  const walk = (n: TreeDir, depth: number, prefix: string): FileTreeRow[] => {
    const rows: FileTreeRow[] = [];
    for (const d of sortedDirs(n)) {
      if (!any(d)) continue;
      const key = prefix + d.name;
      const ct = sums(d);
      const open = !o.closedDirs.has(key) || q !== "";
      rows.push({
        name: d.name,
        depth,
        open,
        ...countTexts(ct.added, ct.deleted, !ct.added && !ct.deleted),
        attrs: { "data-df-dir": key },
      });
      if (open) rows.push(...walk(d, depth + 1, `${key}/`));
    }
    for (const f of sortedFiles(n)) {
      if (!hit(f)) continue;
      rows.push({
        name: f.path.slice(f.path.lastIndexOf("/") + 1),
        depth,
        change: fileChange(f.status),
        mark: f.locked ? "lock" : undefined,
        done: o.isSeen(f),
        current: o.cur === f.path,
        title: f.path,
        ...countTexts(f.added, f.deleted, true),
        attrs: { "data-df-file": f.path },
      });
    }
    return rows;
  };
  const rows = walk(root, 0, "");
  if (!rows.length && q) return noteHTML({ text: t("tasks.diff.filter_empty") });
  return fileTreeRowsHTML(rows);
}

export function treeNavHTML(inner: string, filter: string): string {
  return (
    `<nav class="df-tree" aria-label="${esc(t("tasks.diff.tree_label"))}">` +
    searchHTML({
      id: "df-filter",
      placeholder: t("tasks.diff.filter"),
      label: t("tasks.diff.filter"),
      kbd: false,
      value: filter,
      cls: "df-filter",
    }) +
    fileTreeHTML([], { html: inner, cls: "df-tlist", attrs: { "data-df-tlist": "" } }) +
    fileLegendHTML([
      { change: "A", label: t("tasks.diff.legend.added") },
      { change: "M", label: t("tasks.diff.legend.modified") },
      { change: "D", label: t("tasks.diff.legend.deleted") },
      { mark: "lock", label: t("tasks.diff.legend.locked") },
    ]) +
    `</nav>`
  );
}

export function pickerLabel(n: number): string {
  return t("tasks.diff.picker", { count: n });
}

export function pickerHTML(n: number, inner: string, open: boolean): string {
  return paneBarHTML({
    edge: "none",
    cls: "df-picker",
    html:
      buttonHTML({
        label: pickerLabel(n),
        icon: "file",
        drop: true,
        attrs: { "data-df-pick": "", "aria-expanded": String(open) },
      }) +
      fileTreeHTML([], {
        html: inner,
        pop: true,
        hidden: !open,
        cls: "df-sheet",
        attrs: { "data-df-tlist": "" },
      }),
  });
}

export interface CardView {
  open: boolean;
  seen: boolean;
  loading: boolean;
  failed: boolean;
  range: DiffRange;
  full: boolean;
  stageLabel: (id: string) => string;
  onMachine?: boolean;
}

function badgesHTML(f: DiffFile): string {
  const out: string[] = [];
  const o = { shape: "pill" as const, size: "sm" as const };
  if (f.status === "A") out.push(badgeHTML(t("tasks.diff.badges.added"), "ok", o));
  if (f.status === "D") out.push(badgeHTML(t("tasks.diff.badges.deleted"), "danger", o));
  if (f.locked_changed)
    out.push(badgeHTML(t("tasks.diff.badges.locked_changed"), "warn", { ...o, icon: "lock" }));
  else if (f.locked)
    out.push(badgeHTML(t("tasks.diff.badges.locked"), "accent", { ...o, icon: "lock" }));
  if (f.generated) out.push(badgeHTML(t("tasks.diff.badges.generated"), "muted", o));
  if (f.binary) out.push(badgeHTML(t("tasks.diff.badges.binary"), "muted", o));
  return out.join("");
}

function binaryText(f: DiffFile): string {
  if (f.status === "A") return t("tasks.diff.binary_added", { size: fmtBytes(f.new_size) });
  if (f.status === "D") return t("tasks.diff.binary_deleted", { size: fmtBytes(f.old_size) });
  return t("tasks.diff.binary_size", { old: fmtBytes(f.old_size), new: fmtBytes(f.new_size) });
}

export function foldNote(
  f: DiffFile,
  range: DiffRange,
  stageLabel: (id: string) => string,
  onMachine = false,
): string {
  if (f.binary) return binaryText(f);
  if (f.omitted === "on_machine" || (onMachine && f.omitted === "too_large")) {
    const n = f.added + f.deleted;
    return t("tasks.diff.notes.on_machine", { count: n, lines: num(n) });
  }
  if (f.locked_changed)
    return t("tasks.diff.notes.locked_changed", { stage: stageLabel(f.locked_stage ?? "") });
  if (f.locked && range === "all")
    return t("tasks.diff.notes.locked", { stage: stageLabel(f.locked_stage ?? "") });
  if (f.status === "D")
    return t("tasks.diff.notes.deleted", { count: f.deleted, lines: num(f.deleted) });
  if (f.generated) return t("tasks.diff.notes.generated");
  if (f.omitted === "too_large") {
    const n = f.added + f.deleted;
    return t("tasks.diff.notes.too_large", { count: n, lines: num(n) });
  }
  if (f.omitted === "budget") return t("tasks.diff.notes.budget");
  return "";
}

export function capHTML(f: DiffFile, full: boolean, onMachine = false): string {
  const total = f.added + f.deleted;
  const shown = Math.min(total, f.shown_lines ?? 0);
  const text = onMachine
    ? t("tasks.diff.capped_machine", { shown: num(shown), total: num(total) })
    : full
      ? t("tasks.diff.capped_total", { shown: num(shown), total: num(total) })
      : t("tasks.diff.capped", { shown: num(shown), total: num(total) });
  const btn =
    full || onMachine
      ? ""
      : buttonHTML({
          label: t("tasks.diff.load_rest"),
          variant: "link",
          attrs: { "data-df-load": "" },
        });
  return fileCardStripHTML({ text, tone: "warn", icon: "warn", actionHTML: btn });
}

export function cardBodyHTML(f: DiffFile, v: CardView): string {
  if (v.loading) return fileCardLoadingHTML();
  if (f.patch)
    return (
      `<div class="df-diff" data-df-holder style="--df-est:${patchRows(f.patch) * DIFF_ROW_PX}px"></div>` +
      (f.truncated ? capHTML(f, v.full, v.onMachine) : "")
    );
  if (f.binary) return fileCardStripHTML({ text: binaryText(f) });
  if (f.omitted === "on_machine" || (v.onMachine && f.omitted === "too_large"))
    return fileCardStripHTML({ text: foldNote(f, v.range, v.stageLabel, true) });
  if (v.failed || f.omitted === "too_large" || f.omitted === "budget" || f.truncated)
    return fileCardStripHTML({
      text: foldNote(f, v.range, v.stageLabel),
      actionHTML: buttonHTML({
        label: t("tasks.diff.load_file"),
        variant: "link",
        attrs: { "data-df-load": "" },
      }),
    });
  return fileCardLoadingHTML();
}

export function cardHTML(f: DiffFile, v: CardView): string {
  const note = v.open && !f.locked_changed ? "" : foldNote(f, v.range, v.stageLabel, v.onMachine);
  return fileCardHTML({
    path: f.path,
    open: v.open,
    done: v.seen,
    toggle: { label: t("tasks.diff.toggle"), attrs: { "data-df-toggle": "" } },
    tagsHTML: badgesHTML(f) + (f.binary ? "" : deltaHTML(countTexts(f.added, f.deleted))),
    asideHTML: checkHTML({
      label: t("tasks.diff.seen"),
      checked: v.seen,
      inputAttrs: { "data-df-seen": "" },
    }),
    note,
    noteTone: v.open ? "warn" : "quiet",
    noteActionHTML:
      v.open || f.binary
        ? ""
        : buttonHTML({
            label: t("tasks.diff.show_diff"),
            variant: "link",
            attrs: { "data-df-toggle": "" },
          }),
    bodyHTML: v.open ? cardBodyHTML(f, v) : "",
    attrs: { "data-df-path": f.path },
  });
}

export function loadingHTML(): string {
  return (
    `<div class="df-grid" aria-busy="true" aria-label="${esc(t("tasks.diff.loading"))}">` +
    `<div class="df-tree">${skeletonHTML({ lines: 8 })}</div>` +
    `<div class="df-files">${fileCardSkeletonHTML().repeat(3)}</div></div>`
  );
}

export interface PendingApproval {
  id: string;
  label: string;
  reason: string;
  checksHold: string;
  effect: string;
}

export function approveBarHTML(
  a: PendingApproval,
  seen: number,
  total: number,
  readOnly: boolean,
): string {
  const buttons = readOnly
    ? ""
    : buttonHTML({
        label: t("tasks.diff.approve.request_changes"),
        attrs: { "data-df-request": "" },
      }) +
      buttonHTML({
        label: t("tasks.diff.approve.approve"),
        variant: "primary",
        disabled: a.checksHold !== "",
        title: a.checksHold || undefined,
        attrs: { "data-df-approve": "" },
      });
  return paneBarHTML({
    edge: "bottom",
    label: t("tasks.diff.approve.pending"),
    leadHTML: badgeHTML(t("tasks.diff.approve.pending"), "warn", { shape: "pill", dot: "warn" }),
    title: a.label,
    text: a.reason,
    endHTML:
      noteHTML({
        tag: "span",
        text: seenCountText(seen, total),
        cls: "df-approve-seen",
        attrs: { "data-df-seen-count": "" },
      }) + buttons,
    cls: "df-approve",
  });
}

export function seenCountText(seen: number, total: number): string {
  return t("tasks.diff.seen_count", { seen: num(seen), total: num(total) });
}

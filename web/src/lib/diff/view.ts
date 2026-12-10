// The Cambios tab's markup, built from the shared UI helpers only; task-diff.css places them and
// styles the df- classes. Pure functions of their arguments: task-tab.ts owns the state.

import { locale, SLOT, t, tParts } from "../../i18n";
import { fmtBytes } from "../health";
import { fmtClock, fmtDayClock } from "../time";
import {
  attrsHTML,
  badgeHTML,
  buttonHTML,
  calloutHTML,
  checkHTML,
  chipHTML,
  countHTML,
  esc,
  icoSvg,
  searchHTML,
  segmentedHTML,
  skeletonHTML,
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

// "always": Spanish CLDR data leaves 4-digit numbers ungrouped (1048), next to 25.000 in the same
// bar; the tab groups every count the same way (+1.347 −1.048).
const numFmt = new Intl.NumberFormat(locale, { useGrouping: "always" });
export function num(n: number, lang?: string): string {
  return lang ? new Intl.NumberFormat(lang, { useGrouping: "always" }).format(n) : numFmt.format(n);
}

function countsHTML(added: number, deleted: number, hideZero = false): string {
  const a = hideZero && !added ? "" : `+${num(added)}`;
  const d = hideZero && !deleted ? "" : `−${num(deleted)}`;
  return `<span class="df-add">${a}</span><span class="df-del">${d}</span>`;
}

function codeHTML(text: string): string {
  return `<code class="code-inline">${esc(text)}</code>`;
}

// tParts with each slot filled by ready-made HTML and the rest escaped.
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

// ---- project chips and range ----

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
              cls: clean && p.project_id !== selected ? "df-chip-clean" : undefined,
              attrs: { "data-df-project": p.project_id },
            });
          })
          .join("")
      : "";
  if (!chips && !rangeHTML) return "";
  return (
    `<div class="df-projs" role="group" aria-label="${esc(t("tasks.diff.projects_label"))}">` +
    chips +
    `<span class="df-sp"></span>${rangeHTML}</div>`
  );
}

export function rangeHTML(range: DiffRange, mine: DiffMine | null | undefined): string {
  if (!mine) return "";
  return segmentedHTML(
    "df-range",
    [
      { value: "all", label: t("tasks.diff.range.all") },
      { value: "since", label: t("tasks.diff.range.since"), attrs: { "data-df-since": "" } },
    ],
    range,
    { size: "sm", label: t("tasks.diff.range.label"), cls: "df-range" },
  ).replace(
    // The since option carries the number of files, in the warn tone, after its label.
    /(<label[^>]*data-df-since[^>]*>[\s\S]*?<\/span>)(<\/label>)/,
    `$1${countHTML(mine.files, { pill: true, size: "sm", tone: "warn", cls: "df-range-count" })}$2`,
  );
}

// ---- notices ----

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
      sha: `<span class="df-mono">${esc(shortSha(sha))}</span>`,
    },
  );
  const warn = lockedSinceText(files.length, locked);
  return calloutHTML({
    tone: "accent",
    icon: "clock",
    bodyHTML: main + (warn ? ` <span class="df-warn">${esc(warn)}</span>` : ""),
    cls: "df-since",
  });
}

export interface NoticeContext {
  // Names of the task's other projects that have files.
  others: string[];
  range: DiffRange;
  mineLabel: string;
}

// The block a project shows instead of files: its error, or why it has none.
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
    // A person who may change the project gets the way there; the rest only read why.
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

// Where the diff of a runner project comes from: the run that sent it, and a warning when the task
// has moved on since.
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
  let out = `<p class="df-snap">${icoSvg("monitor", { size: "sm" })}<span>${esc(line)}</span></p>`;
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

// ---- summary bar ----

function sparkHTML(added: number, deleted: number): string {
  const boxes = sparkBoxes(added, deleted)
    .map((b) => `<i${b ? ` class="df-spark-${b}"` : ""}></i>`)
    .join("");
  return `<span class="df-spark" aria-hidden="true">${boxes}</span>`;
}

export interface BarOptions {
  style: DiffStyle;
  phone: boolean;
  anyOpen: boolean;
}

export function summaryBarHTML(p: DiffProject, files: DiffFile[], o: BarOptions): string {
  const added = files.reduce((n, f) => n + f.added, 0);
  const deleted = files.reduce((n, f) => n + f.deleted, 0);
  const stat =
    `<span class="df-stat"><strong>${esc(t("tasks.diff.files", { count: files.length }))}</strong>` +
    `${countsHTML(added, deleted)}${sparkHTML(added, deleted)}</span>`;
  const left = p.from ? shortSha(p.from.sha) : p.base.branch;
  const refs =
    `<span class="df-refs">${icoSvg("branch", { size: "sm" })}${codeHTML(left)}…${codeHTML(shortSha(p.head.sha))}` +
    `<span>· ${esc(t("tasks.diff.commits", { count: p.commits }))}</span></span>`;
  const style = o.phone
    ? ""
    : segmentedHTML(
        "df-style",
        [
          { value: "unified", label: t("tasks.diff.style.unified") },
          { value: "split", label: t("tasks.diff.style.split") },
        ],
        o.style,
        { size: "sm", label: t("tasks.diff.style.label"), cls: "df-style" },
      );
  const foldLabel = o.anyOpen ? t("tasks.diff.fold_all") : t("tasks.diff.unfold_all");
  const fold = buttonHTML({
    label: foldLabel,
    iconOnly: true,
    icon: "chevrons-v",
    size: "sm",
    attrs: { "data-df-foldall": "", "aria-pressed": String(!o.anyOpen) },
  });
  return `<div class="df-bar">${stat}${refs}<span class="df-sp"></span>${style}${fold}</div>`;
}

// ---- tree ----

export interface TreeOptions {
  filter: string;
  closedDirs: ReadonlySet<string>;
  isSeen: (f: DiffFile) => boolean;
  cur: string;
}

function statusLetterHTML(status: string): string {
  const s = status === "A" || status === "D" ? status : "M";
  return `<i class="df-st" data-st="${s}" aria-hidden="true">${s}</i>`;
}

export function treeHTML(root: TreeDir, o: TreeOptions): string {
  const q = o.filter.trim().toLowerCase();
  const hit = (f: DiffFile) => !q || f.path.toLowerCase().includes(q);
  const any = (d: TreeDir): boolean => d.files.some(hit) || [...d.dirs.values()].some(any);
  // A folder's +/− add up the files the filter leaves listed, so they describe what shows below.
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
  const walk = (n: TreeDir, depth: number, prefix: string): string => {
    let h = "";
    for (const d of sortedDirs(n)) {
      if (!any(d)) continue;
      const key = prefix + d.name;
      const ct = sums(d);
      const closed = o.closedDirs.has(key) && !q;
      const own = {
        type: "button",
        class: closed ? "df-tn df-tn-dir is-closed" : "df-tn df-tn-dir",
        "data-df-dir": key,
        "aria-expanded": String(!closed),
        style: `--df-depth:${depth}`,
      };
      h +=
        `<button${attrsHTML(own)}>` +
        `${icoSvg("chevron-down", { size: "sm", cls: "df-chev" })}<span class="df-nm">${esc(d.name)}</span>` +
        `<span class="df-ct">${countsHTML(ct.added, ct.deleted, !ct.added && !ct.deleted)}</span></button>`;
      if (!closed) h += walk(d, depth + 1, `${key}/`);
    }
    for (const f of sortedFiles(n)) {
      if (!hit(f)) continue;
      const base = f.path.slice(f.path.lastIndexOf("/") + 1);
      const cls = [
        "df-tn",
        f.status === "D" && "is-gone",
        o.isSeen(f) && "is-seen",
        o.cur === f.path && "is-cur",
      ]
        .filter(Boolean)
        .join(" ");
      const lock = f.locked ? icoSvg("lock", { size: "sm", cls: "df-lk" }) : "";
      const own = {
        type: "button",
        class: cls,
        "data-df-file": f.path,
        title: f.path,
        style: `--df-depth:${depth}`,
      };
      h +=
        `<button${attrsHTML(own)}>` +
        `${statusLetterHTML(f.status)}<span class="df-nmw"><span class="df-nm">${esc(base)}</span>${lock}</span>` +
        `<span class="df-ct">${countsHTML(f.added, f.deleted, true)}</span></button>`;
    }
    return h;
  };
  const out = walk(root, 0, "");
  if (!out && q) return `<p class="df-tempty">${esc(t("tasks.diff.filter_empty"))}</p>`;
  return out;
}

export function treeNavHTML(inner: string, filter: string): string {
  const legend =
    `<div class="df-legend">` +
    `<span>${statusLetterHTML("A")}${esc(t("tasks.diff.legend.added"))}</span>` +
    `<span>${statusLetterHTML("M")}${esc(t("tasks.diff.legend.modified"))}</span>` +
    `<span>${statusLetterHTML("D")}${esc(t("tasks.diff.legend.deleted"))}</span>` +
    `<span>${icoSvg("lock", { size: "sm", cls: "df-lk" })}${esc(t("tasks.diff.legend.locked"))}</span></div>`;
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
    `<div class="df-tlist" data-df-tlist>${inner}</div>${legend}</nav>`
  );
}

export function pickerLabel(n: number): string {
  return t("tasks.diff.picker", { count: n });
}

export function pickerHTML(n: number, inner: string, open: boolean): string {
  return (
    `<div class="df-picker${open ? " is-open" : ""}">` +
    buttonHTML({
      label: pickerLabel(n),
      icon: "file",
      trailingHTML: icoSvg("chevron-down", { size: "sm", cls: "df-picker-chev" }),
      attrs: { "data-df-pick": "", "aria-expanded": String(open) },
      cls: "df-picker-btn",
    }) +
    `<div class="df-sheet" data-df-tlist ${open ? "" : "hidden"}>${inner}</div></div>`
  );
}

// ---- file cards ----

export interface CardView {
  open: boolean;
  seen: boolean;
  loading: boolean;
  // Its path load failed: offer it again instead of retrying on its own.
  failed: boolean;
  range: DiffRange;
  // The patch came from path mode: there is nothing more to load.
  full: boolean;
  stageLabel: (id: string) => string;
  // The project's code lives on a runner: what the snapshot left out stays on the machine.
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

// Why a card is folded, in one sentence; "" when it is folded only because someone folded it.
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

function skeletonBodyHTML(): string {
  return `<div class="df-ph">${skeletonHTML({ lines: 4 })}</div>`;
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
  return `<div class="df-cap">${icoSvg("warn", { size: "sm" })}<span class="df-cap-t">${esc(text)}</span>${btn}</div>`;
}

// What an open card shows under its header.
export function cardBodyHTML(f: DiffFile, v: CardView): string {
  if (v.loading) return skeletonBodyHTML();
  if (f.patch)
    return (
      `<div class="df-diff" data-df-holder style="--df-est:${patchRows(f.patch) * DIFF_ROW_PX}px"></div>` +
      (f.truncated ? capHTML(f, v.full, v.onMachine) : "")
    );
  if (f.binary) return `<div class="df-why">${esc(binaryText(f))}</div>`;
  // The machine kept it: a path request would get the same answer.
  if (f.omitted === "on_machine" || (v.onMachine && f.omitted === "too_large"))
    return `<div class="df-why"><span class="df-why-t">${esc(foldNote(f, v.range, v.stageLabel, true))}</span></div>`;
  if (v.failed || f.omitted === "too_large" || f.omitted === "budget" || f.truncated)
    return (
      `<div class="df-why"><span class="df-why-t">${esc(foldNote(f, v.range, v.stageLabel))}</span>` +
      buttonHTML({
        label: t("tasks.diff.load_file"),
        variant: "link",
        attrs: { "data-df-load": "" },
      }) +
      `</div>`
    );
  // generated or deleted without a patch yet: task-tab.ts loads it.
  return skeletonBodyHTML();
}

export function cardHTML(f: DiffFile, v: CardView): string {
  const i = f.path.lastIndexOf("/");
  const dir = f.path.slice(0, i + 1);
  const base = f.path.slice(i + 1);
  const cls = ["df-card", !v.open && "is-shut", v.seen && "is-seen"].filter(Boolean).join(" ");
  const toggle = buttonHTML({
    label: t("tasks.diff.toggle"),
    iconOnly: true,
    icon: "chevron-down",
    variant: "ghost",
    size: "xs",
    cls: "df-tg",
    attrs: { "data-df-toggle": "", "aria-expanded": String(v.open) },
  });
  const seen = checkHTML({
    label: t("tasks.diff.seen"),
    checked: v.seen,
    cls: "df-seen",
    inputAttrs: { "data-df-seen": "" },
  });
  // An open card says why it is there only for a locked test that changed: it is why the task
  // stopped. The other notes explain a fold.
  const note = v.open && !f.locked_changed ? "" : foldNote(f, v.range, v.stageLabel, v.onMachine);
  const shutnote = !note
    ? ""
    : v.open
      ? `<div class="df-shutnote is-warn">${esc(note)}</div>`
      : `<div class="df-shutnote">${esc(note)}` +
        (f.binary
          ? ""
          : buttonHTML({
              label: t("tasks.diff.show_diff"),
              variant: "link",
              attrs: { "data-df-toggle": "" },
            })) +
        `</div>`;
  return (
    `<article class="${cls}" data-df-path="${esc(f.path)}">` +
    `<header class="df-fh">${toggle}` +
    `<span class="df-path" title="${esc(f.path)}"><bdi><span class="df-dir">${esc(dir)}</span><span class="df-base">${esc(base)}</span></bdi></span>` +
    `${badgesHTML(f)}${f.binary ? "" : `<span class="df-ct">${countsHTML(f.added, f.deleted)}</span>`}` +
    `<span class="df-sp"></span>${seen}</header>` +
    shutnote +
    `<div class="df-fb" data-df-body>${v.open ? cardBodyHTML(f, v) : ""}</div></article>`
  );
}

// ---- loading ----

export function loadingHTML(): string {
  const tree = `<div class="df-tree df-tree-ph">${skeletonHTML({ lines: 8 })}</div>`;
  const card =
    `<div class="df-card"><div class="df-fh">${icoSvg("chevron-down", { size: "sm", cls: "df-ph-chev" })}` +
    `${skeletonHTML({ cls: "df-ph-path" })}</div>${`<div class="df-ph">${skeletonHTML({ lines: 6 })}</div>`}</div>`;
  return (
    `<div class="df-grid" aria-busy="true" aria-label="${esc(t("tasks.diff.loading"))}">${tree}` +
    `<div class="df-files">${card.repeat(3)}</div></div>`
  );
}

// ---- approval bar ----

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
  const reason = a.reason ? ` · ${esc(a.reason)}` : "";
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
        cls: "df-approve-go",
      });
  return (
    `<div class="df-approve" role="region" aria-label="${esc(t("tasks.diff.approve.pending"))}">` +
    badgeHTML(t("tasks.diff.approve.pending"), "warn", { shape: "pill", dot: "warn" }) +
    `<span class="df-approve-t"><strong>${esc(a.label)}</strong>${reason}</span>` +
    `<span class="df-approve-seen" data-df-seen-count>${esc(seenCountText(seen, total))}</span>` +
    buttons +
    `</div>`
  );
}

export function seenCountText(seen: number, total: number): string {
  return t("tasks.diff.seen_count", { seen: num(seen), total: num(total) });
}

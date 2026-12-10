// Resumen: how the project's tests are doing. With a library it shows the collections' runs; before
// one exists it shows the tester's rounds in the project's tasks (summary.mode).

import { t } from "../../../i18n";
import { listOf } from "../../format";
import { taskAnchor } from "../../test-cases";
import {
  getSummary,
  type EnvRef,
  type LibraryFailing,
  type LibrarySummary,
  type Notice,
  type Square,
  type SquareKind,
  type Summary,
  type SummaryRow,
  type TaskFailing,
  type TaskRound,
  type TaskRoundsRow,
  type TaskVerdict,
  type TasksSummary,
} from "../../tests-api";
import { badgeHTML, dotHTML, type BadgeTone, type DotTone } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { icoSvg } from "../../ui/icon";
import { panelHTML } from "../../ui/panel";
import { chartLegendHTML } from "../../ui/chart";
import { progressBarHTML, type ProgressTone } from "../../ui/progress";
import { statGroupHTML, statTileHTML } from "../../ui/stat";
import type { Mounted, TabDef, TestsCtx } from "../context";
import {
  dayShort,
  envOrList,
  needMissing,
  needShort,
  pctWhole,
  scheduleText,
  whenShort,
  whenSince,
} from "../format";
import type { Outcome } from "../outcome";
import { routeURL } from "../router";
import { legendHTML, squareStripHTML, verdictTicksHTML } from "../squares";
import { metaHTML } from "../steps-view";
import { loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

export interface SummaryView {
  projectId: string;
  tasksWithTests: number;
  now?: Date;
}

const KIND_TONE: Record<SquareKind, BadgeTone> = {
  ok: "ok",
  bad: "danger",
  warn: "warn",
  none: "neutral",
};

// The blocked bar's segments: one categorical tone per kind, each also on its legend swatch, so a
// segment maps to its label. Six kinds plus "other" fit in the eight tones without repeating.
const BAR_TONES: ProgressTone[] = [
  "viz-1",
  "viz-2",
  "viz-3",
  "viz-4",
  "viz-5",
  "viz-6",
  "viz-7",
  "viz-8",
];

const KNOWN_NEEDS = new Set([
  "account",
  "third_party_account",
  "device",
  "environment",
  "judgment",
]);

// The kinds with blocked runs, in the daemon's order (most first), with every kind the UI has no
// name for folded into one "other" at the end: the catch-all never sits among the real kinds.
export function blockedKinds(
  byKind: Array<{ kind: string; count: number }>,
): Array<{ kind: string; count: number }> {
  const known = byKind.filter((k) => k.count > 0 && KNOWN_NEEDS.has(k.kind));
  const other = byKind
    .filter((k) => !KNOWN_NEEDS.has(k.kind))
    .reduce((n, k) => n + Math.max(0, k.count), 0);
  return other > 0 ? [...known, { kind: "other", count: other }] : known;
}

function ofHTML(part: number, whole: number): string {
  return `${esc(String(part))} <small class="tp-of">${esc(t("tests.summary.of", { total: whole }))}</small>`;
}

// ---------------------------------------------------------------- metrics

// Where a library break can land: the collections' environments, Sandbox aside (a break is a
// pass→fail anywhere but a Sandbox). One entry per environment, in the rows' order.
export function breakEnvs(rows: SummaryRow[]): EnvRef[] {
  const seen = new Set<string>();
  const out: EnvRef[] = [];
  for (const r of rows) {
    if (r.environment.kind === "sandbox" || seen.has(r.environment.id)) continue;
    seen.add(r.environment.id);
    out.push(r.environment);
  }
  return out;
}

function libraryMetrics(lib: LibrarySummary, v: SummaryView): string[] {
  const rate = lib.pass_rate_30d;
  const rateTile = statTileHTML({
    label: t("tests.summary.metric.pass_rate"),
    value: rate.total ? pctWhole(rate.passed, rate.total) : "–",
    sub: rate.total ? t("tests.summary.metric.pass_rate_sub") : t("tests.summary.metric.never_ran"),
  });
  const br = lib.breaks;
  const seen = br.stopped + br.escaped;
  let breakSub: string;
  if (br.escaped && br.escaped_last) {
    const last = br.escaped_last;
    const day = dayShort(last.at, v.now);
    breakSub = last.collection_name
      ? t("tests.summary.metric.escaped", {
          count: br.escaped,
          env: last.environment,
          name: last.collection_name,
          day,
        })
      : t("tests.summary.metric.escaped_case", {
          count: br.escaped,
          env: last.environment,
          day,
          key: last.case_key,
        });
  } else if (!seen) breakSub = t("tests.summary.metric.no_breaks");
  else {
    const reach = breakEnvs(lib.rows);
    breakSub = reach.length
      ? t("tests.summary.metric.none_escaped_to", { envs: envOrList(reach) })
      : t("tests.summary.metric.none_escaped");
  }
  const breaksTile = statTileHTML({
    label: t("tests.summary.metric.breaks"),
    valueHTML: seen ? ofHTML(br.stopped, seen) : "–",
    sub: breakSub,
    attrs: { title: t("tests.summary.metric.breaks_how") },
  });
  const cr = lib.critical;
  const missing = cr.missing.map((f) => f.name);
  let critSub: string;
  // Features belong to a project: Sin proyecto gets no prompt to mark one.
  if (!cr.total && v.projectId === "none")
    critSub = esc(t("tests.summary.metric.no_features_here"));
  else if (!cr.total)
    critSub = `<a href="${esc(routeURL({ project: v.projectId, tab: "library" }))}">${esc(t("tests.summary.metric.mark_critical"))}</a>`;
  else if (missing.length)
    critSub = esc(
      missing.length === 1
        ? t("tests.summary.metric.missing_one", { list: missing[0] })
        : t("tests.summary.metric.missing_many", { list: listOf(missing) }),
    );
  else critSub = esc(t("tests.summary.metric.all_critical"));
  const critTile = statTileHTML({
    label: t("tests.summary.metric.critical"),
    valueHTML: cr.total ? ofHTML(cr.covered, cr.total) : "–",
    subHTML: critSub,
  });
  return [rateTile, breaksTile, critTile];
}

function tasksMetrics(ts: TasksSummary, v: SummaryView): string[] {
  const casesTile = statTileHTML({
    label: t("tests.summary.metric.with_video"),
    valueHTML: ofHTML(ts.passed_with_video, ts.cases),
    sub: t("tests.summary.metric.with_video_sub", {
      count: v.tasksWithTests || ts.rounds.tasks,
      waived: ts.waived,
    }),
  });
  const roundsTile = statTileHTML({
    label: t("tests.summary.metric.rounds"),
    valueHTML: ofHTML(ts.rounds.with_fail, ts.rounds.total),
    sub: t("tests.summary.metric.rounds_sub"),
  });
  const kinds = blockedKinds(ts.blocked.by_kind);
  const bar = kinds.length
    ? progressBarHTML(
        kinds.map((k, i) => ({
          value: k.count,
          tone: BAR_TONES[i % BAR_TONES.length],
          label: t("tests.summary.metric.blocked_part", {
            kind: needShort(k.kind),
            count: k.count,
          }),
        })),
        { size: "sm", cls: "tp-nbar" },
      )
    : "";
  const blockedTile = statTileHTML({
    label: t("tests.summary.metric.blocked"),
    value: String(ts.blocked.total),
    sparkHTML: bar || undefined,
    subHTML: kinds.length
      ? chartLegendHTML(
          kinds.map((k, i) => ({
            label: needShort(k.kind),
            value: String(k.count),
            color: `var(--${BAR_TONES[i % BAR_TONES.length]})`,
            swatch: "square" as const,
          })),
          { cls: "tp-nlegend" },
        )
      : esc(t("tests.summary.metric.no_blocked")),
  });
  return [casesTile, roundsTile, blockedTile];
}

export function metricsHTML(s: Summary, v: SummaryView): string {
  const tiles =
    s.mode === "library" && s.library ? libraryMetrics(s.library, v) : tasksMetrics(s.tasks, v);
  return `<div class="tp-mets">${statGroupHTML(tiles, { layout: "strip", label: t("tests.summary.metrics_label") })}</div>`;
}

// ---------------------------------------------------------------- runs panel

function batchTip(sq: Square, now?: Date): string {
  const tip = t("tests.summary.square.tip", {
    when: whenShort(sq.at, now),
    result: t("tests.summary.ratio", { passed: sq.passed, total: sq.total }),
  });
  const keys = [
    ...sq.failed_keys.map((key) => t("tests.summary.square.failed_key", { key })),
    ...sq.blocked_keys.map((key) => t("tests.summary.square.blocked_key", { key })),
  ];
  return keys.length ? t("tests.summary.square.tip_keys", { tip, keys: listOf(keys) }) : tip;
}

function lastHTML(badge: string, when: string): string {
  return `<span class="tp-rl">${badge}<span>${esc(when)}</span></span>`;
}

export function libraryRowHTML(r: SummaryRow, v: SummaryView): string {
  const href = routeURL({
    project: v.projectId,
    tab: "runs",
    params: { collection_id: r.collection_id, environment_id: r.environment.id },
  });
  const where = [r.environment.label, scheduleText(r.trigger, r.schedule, r.schedule_tz)];
  const name = `<span class="tp-rn"><b>${esc(r.collection_name)}</b>${metaHTML(where)}</span>`;
  if (!r.squares.length) {
    return (
      `<a class="tp-rr" href="${esc(href)}">${name}` +
      `<span class="tp-rr-sqs tp-muted">${esc(t("tests.summary.never_ran"))}</span><span class="tp-rl"></span></a>`
    );
  }
  // A queued or running batch has a partial count and no result: as a green "2/6" it read like a
  // finished partial pass. It stays out of the strip and the badge says it is running, as in
  // Corridas; its square lands when it finishes.
  const done = r.squares.filter((sq) => !squareLive(sq));
  const strip = done.length
    ? squareStripHTML(
        done.map((sq) => ({ kind: sq.kind, tip: batchTip(sq, v.now) })),
        {
          label: t("tests.summary.strip_label", {
            name: r.collection_name,
            env: r.environment.label,
          }),
        },
      )
    : "";
  const last = r.last ?? r.squares[r.squares.length - 1];
  const badge = squareLive(last)
    ? badgeHTML(t("tests.summary.running"), "info", {
        shape: "pill",
        pulse: true,
        title: t("tests.summary.running_so_far", { passed: last.passed, total: last.total }),
      })
    : badgeHTML(
        t("tests.summary.ratio", { passed: last.passed, total: last.total }),
        KIND_TONE[last.kind],
        { shape: "pill" },
      );
  return (
    `<a class="tp-rr" href="${esc(href)}">${name}<span class="tp-rr-sqs">${strip}</span>` +
    `${lastHTML(badge, whenShort(last.at, v.now))}</a>`
  );
}

export const squareLive = (sq: Pick<Square, "status">): boolean =>
  sq.status === "queued" || sq.status === "running";

function roundParts(r: TaskRound): string {
  const parts: string[] = [];
  if (r.pass) parts.push(t("tests.summary.round.passed", { count: r.pass }));
  if (r.fail) parts.push(t("tests.summary.round.failed", { count: r.fail }));
  if (r.blocked) parts.push(t("tests.summary.round.blocked", { count: r.blocked }));
  if (r.waived) parts.push(t("tests.summary.round.waived", { count: r.waived }));
  return listOf(parts);
}

export function roundTip(r: TaskRound, now?: Date): string {
  return t("tests.summary.round.tip", {
    round: r.round,
    parts: roundParts(r),
    when: whenShort(r.at, now),
  });
}

// A task title often starts with its own key ("SHOP-9001: Theme setting"); the row already shows
// the key on the line above. A note in parentheses right after the key ("SHOP-3043 (v2): Login…")
// belongs to the key: the key line reads "SHOP-3043 (v2)" and the title "Login…".
export function keyAndTitle(title: string, key: string): { key: string; title: string } {
  const k = key.trim();
  if (!k || !title.startsWith(k)) return { key, title };
  let rest = title.slice(k.length);
  let shown = key;
  const note = /^\s*(\([^()]*\))(?=$|[\s:·\-–—|])/.exec(rest);
  if (note) {
    shown = `${k} ${note[1]}`;
    rest = rest.slice(note[0].length);
  }
  if (rest && !/^[\s:·\-–—|]/.test(rest)) return { key, title };
  const stripped = rest.replace(/^[\s:·\-–—|]+/, "");
  return stripped ? { key: shown, title: stripped } : { key, title };
}

export function taskRowHTML(r: TaskRoundsRow, v: SummaryView): string {
  const href = taskAnchor(r.task_id, r.board_id, "tests");
  const kt = keyAndTitle(r.title, r.task_key);
  const name =
    `<span class="tp-rn"><b>${esc(kt.key)}</b>` +
    `${metaHTML([kt.title, r.stage_label].filter(Boolean))}</span>`;
  if (!r.rounds.length) {
    return (
      `<a class="tp-rr" href="${esc(href)}">${name}` +
      `<span class="tp-rr-sqs tp-muted">${esc(t("tests.summary.closed_untested_row", { count: r.untested_cases }))}</span>` +
      `${lastHTML(badgeHTML(t("tests.summary.untested"), "warn", { shape: "pill" }), "")}</a>`
    );
  }
  const strip = squareStripHTML(
    r.rounds.map((x) => ({ kind: x.kind, tip: roundTip(x, v.now) })),
    { label: t("tests.summary.rounds_label", { key: r.task_key }) },
  );
  const last = r.rounds[r.rounds.length - 1];
  const ran = last.pass + last.fail + last.blocked;
  const label = ran
    ? t("tests.summary.ratio", { passed: last.pass, total: ran + last.waived })
    : t("tests.summary.round.waived", { count: last.waived });
  const badge = badgeHTML(label, KIND_TONE[last.kind], { shape: "pill" });
  return (
    `<a class="tp-rr" href="${esc(href)}">${name}<span class="tp-rr-sqs">${strip}</span>` +
    `${lastHTML(badge, whenShort(last.at, v.now))}</a>`
  );
}

export function runsPanelHTML(s: Summary, v: SummaryView): string {
  const lib = s.mode === "library" ? s.library : null;
  const library = Boolean(lib);
  const rows = lib
    ? lib.rows.map((r) => libraryRowHTML(r, v)).join("")
    : s.tasks.rows.map((r) => taskRowHTML(r, v)).join("");
  const kinds: SquareKind[] = library ? ["ok", "bad", "warn"] : ["ok", "bad", "warn", "none"];
  const empty = emptyStateHTML({
    size: "inline",
    body: library ? t("tests.summary.no_collections") : t("tests.summary.no_rounds"),
  });
  return panelHTML({
    title: library ? t("tests.summary.runs_title") : t("tests.summary.rounds_title"),
    asideHTML: legendHTML(kinds),
    bodyHTML: rows ? `<div class="tp-rrs">${rows}</div>` : empty,
    cls: "tp-panel",
  });
}

// ---------------------------------------------------------------- failing now

const VERDICT_OUTCOME: Record<TaskVerdict, Outcome> = {
  pass: "pass",
  fail: "fail",
  blocked: "blocked",
  waived: "not_run",
};

function failingLine(
  outcome: Outcome,
  since: string,
  needKind: string,
  needLabel: string,
  now?: Date,
): string {
  const when = whenSince(since, now);
  switch (outcome) {
    case "fail":
      return t("tests.summary.failing.fails_since", { when });
    case "flaky":
      return t("tests.summary.failing.flaky_since", { when });
    case "blocked": {
      const need = needMissing(needKind, needLabel);
      return need
        ? t("tests.summary.failing.blocked_need", { when, need })
        : t("tests.summary.failing.blocked_since", { when });
    }
    case "not_run":
    case "pass":
    default:
      return t("tests.summary.failing.not_run_since", { when });
  }
}

function failRowHTML(o: {
  tone: DotTone;
  key: string;
  title: string;
  meta: string[];
  ticks: Outcome[];
  action: { label: string; href: string };
}): string {
  return (
    `<div class="tp-fl">${dotHTML(o.tone, { cls: "tp-fl-dot" })}` +
    `<span class="tp-ft"><b><span class="tp-key">${esc(o.key)}</span> ${esc(o.title)}</b>${metaHTML(o.meta)}</span>` +
    `${o.ticks.length ? verdictTicksHTML(o.ticks) : "<span></span>"}` +
    buttonHTML({ label: o.action.label, href: o.action.href, size: "sm" }) +
    `</div>`
  );
}

export function libraryFailHTML(f: LibraryFailing, v: SummaryView): string {
  let action: { label: string; href: string };
  switch (f.action) {
    case "video":
      action = {
        label: t("tests.summary.failing.see_video"),
        href: routeURL({ project: v.projectId, view: "case", caseRef: f.key, runId: f.action_ref }),
      };
      break;
    case "account":
      action = {
        label: t("tests.summary.failing.load_account"),
        href: routeURL({ project: v.projectId, tab: "envs" }),
      };
      break;
    case "runs":
    default:
      action = {
        label: t("tests.summary.failing.see_runs"),
        href: routeURL({
          project: v.projectId,
          tab: "runs",
          params: { environment_id: f.environment.id },
        }),
      };
  }
  return failRowHTML({
    tone: f.outcome === "fail" ? "danger" : "warn",
    key: f.key,
    title: f.title,
    meta: [f.environment.label, failingLine(f.outcome, f.since, f.need_kind, f.need_label, v.now)],
    ticks: f.history.map((h) => h.outcome),
    action,
  });
}

export function taskFailHTML(f: TaskFailing, v: SummaryView): string {
  return failRowHTML({
    tone: f.outcome === "fail" ? "danger" : "warn",
    key: f.key,
    title: f.title,
    meta: [f.task_key, failingLine(f.outcome, f.since, f.need_kind, "", v.now)],
    ticks: f.history.map((h) => VERDICT_OUTCOME[h]),
    action: {
      label: t("tests.summary.failing.see_task"),
      href: taskAnchor(f.task_id, f.board_id, f.key),
    },
  });
}

export function failingPanelHTML(s: Summary, v: SummaryView): string {
  const rows =
    s.mode === "library" && s.library
      ? s.library.failing.map((f) => libraryFailHTML(f, v)).join("")
      : s.tasks.failing.map((f) => taskFailHTML(f, v)).join("");
  return panelHTML({
    title: t("tests.summary.failing.title"),
    bodyHTML: rows
      ? `<div class="tp-fls">${rows}</div>`
      : emptyStateHTML({ size: "inline", body: t("tests.summary.failing.empty") }),
    cls: "tp-panel",
  });
}

// ---------------------------------------------------------------- to do

const num = (x: string | number | undefined): number => Number(x ?? 0) || 0;
const str = (x: string | number | undefined): string => (x === undefined ? "" : String(x));

interface TodoView {
  tone: DotTone;
  title: string;
  meta: string;
  href: string;
}

export function todoOf(n: Notice, s: Summary, v: SummaryView): TodoView | null {
  const a = n.args;
  switch (n.kind) {
    case "critical_feature_without_cases":
      return {
        tone: "danger",
        title: t("tests.summary.todo.critical_title", { feature: str(a.feature) }),
        meta: t("tests.summary.todo.critical_meta"),
        href: routeURL({ project: v.projectId, tab: "library" }),
      };
    case "task_closed_untested": {
      const row = s.tasks.rows.find((r) => r.task_id === str(a.task_id));
      const count = num(a.cases);
      return {
        tone: "warn",
        title: t("tests.summary.todo.closed_title", { key: str(a.task_key) }),
        meta: row?.stage_label
          ? t("tests.summary.todo.closed_meta", { stage: row.stage_label, count })
          : t("tests.summary.todo.closed_meta_plain", { count }),
        href: taskAnchor(str(a.task_id), str(a.board_id), "tests"),
      };
    }
    case "candidates_pending":
      return {
        tone: "accent",
        title: t("tests.summary.todo.candidates_title", { count: num(a.count) }),
        meta:
          s.mode === "library" && str(a.tasks)
            ? t("tests.summary.todo.candidates_from", { tasks: str(a.tasks) })
            : t("tests.summary.todo.candidates_build"),
        href: routeURL({ project: v.projectId, tab: "review" }),
      };
    case "case_failing":
    case "candidates":
    case "flaky":
    case "closed_untested":
    default:
      return null;
  }
}

export function todoPanelHTML(s: Summary, v: SummaryView): string {
  const rows = s.todo
    .map((n) => todoOf(n, s, v))
    .filter((x): x is TodoView => x !== null)
    .map(
      (x) =>
        `<a class="tp-at" href="${esc(x.href)}">${dotHTML(x.tone, { cls: "tp-fl-dot" })}` +
        `<span class="tp-at-text"><b>${esc(x.title)}</b><span>${esc(x.meta)}</span></span>` +
        `<span class="tp-at-go">${icoSvg("chevron-right", { size: "sm" })}</span></a>`,
    )
    .join("");
  return panelHTML({
    title: t("tests.summary.todo.title"),
    bodyHTML: rows
      ? `<div class="tp-ats">${rows}</div>`
      : emptyStateHTML({ size: "inline", body: t("tests.summary.todo.empty") }),
    cls: "tp-panel",
  });
}

export function summaryHTML(s: Summary, v: SummaryView): string {
  return (
    metricsHTML(s, v) +
    runsPanelHTML(s, v) +
    `<div class="tp-two">${failingPanelHTML(s, v)}${todoPanelHTML(s, v)}</div>`
  );
}

// ---------------------------------------------------------------- mount

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  let data: Summary | null = null;
  let stale = false;
  let seq = 0;
  const view = (): SummaryView => ({
    projectId: ctx.projectId,
    tasksWithTests: ctx.project?.tasks_with_tests ?? 0,
  });

  const paint = () => {
    if (!data) return;
    const html =
      (stale ? staleHTML() : "") + `<div class="tp-summary">${summaryHTML(data, view())}</div>`;
    if (host.dataset.sig === html) return;
    host.innerHTML = html;
    host.dataset.sig = html;
  };

  async function load(): Promise<void> {
    const mine = ++seq;
    if (!data) host.innerHTML = loadingHTML("rows");
    try {
      const res = await getSummary(ctx.projectId);
      if (mine !== seq || ctx.signal.aborted) return;
      data = res;
      stale = false;
      paint();
    } catch (err) {
      if (mine !== seq || ctx.signal.aborted) return;
      if (data) {
        stale = true;
        paint();
      } else {
        delete host.dataset.sig;
        host.innerHTML = loadErrorHTML(err, "data-tp-retry-summary");
      }
    }
  }

  host.addEventListener(
    "click",
    (e) => {
      if ((e.target as HTMLElement).closest("[data-tp-retry-summary]")) void load();
    },
    { signal: ctx.signal },
  );
  void load();
  return {
    destroy() {
      delete host.dataset.sig;
    },
    refresh: () => void load(),
  };
}

export const tab: TabDef = { id: "summary", mount };

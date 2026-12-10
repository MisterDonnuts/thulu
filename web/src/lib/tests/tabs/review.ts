// Por revisar: the candidates that came out of merged tasks, list on the left and the chosen one on
// the right shown like a full case (recommendation, how it enters the library, the main run's video
// and steps). Deciding moves to the next one, with Deshacer in the toast; several can go at once.

import { SLOT, t, tParts } from "../../../i18n";
import { api } from "../../api";
import { apiBase } from "../../auth";
import { parseChapters, type Chapter } from "../../evidence-view";
import { listOf } from "../../format";
import { taskHref } from "../../links";
import type { TestCase } from "../../test-cases";
import { actionBarHTML } from "../../ui/action-bar";
import { badgeHTML, type BadgeTone } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { calloutHTML } from "../../ui/callout";
import { attrsHTML, esc } from "../../ui/dom";
import { disclosureHTML } from "../../ui/disclosure";
import { emptyStateHTML } from "../../ui/empty";
import { kbdHTML } from "../../ui/kbd";
import { bindMenu, menuHTML, type MenuEntry, type MenuHandle } from "../../ui/menu";
import { tokenHTML } from "../../ui/token";
import {
  decideCandidate,
  decideCandidates,
  ERR,
  errorCode,
  getCandidate,
  listCandidates,
  listCollections,
  listFeatures,
  undoCandidates,
  type BulkAction,
  type BulkDecisionResponse,
  type CandidateDetailResponse,
  type CandidateGroup,
  type CandidateRow,
  type CandidateSuggestion,
  type Collection,
  type Decision,
  type DecisionAction,
  type DecisionResponse,
  type EnvRef,
  type Feature,
  type KeyRef,
  type RecordingStats,
  type StepView,
} from "../../tests-api";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { envList, whenShort } from "../format";
import { routeURL, type TestsRoute } from "../router";
import { applyIndeterminate } from "../selection";
import {
  bandHTML,
  bindPlayer,
  metaHTML,
  playerHTML,
  stepsHTML,
  type BandTone,
} from "../steps-view";
import { errorText, loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

export const tab: TabDef = { id: "review", mount };

const PHONE = "(max-width: 900px)";

// The list (--trv-list-w 340 px plus the 16 px gap, review.css) and the detail share the tab's
// width, which the sidebar narrows: the window's width cannot tell when they fit. Below NARROW_PX
// the tab shows the list or the detail; a detail narrower than STACK_PX puts the video above
// the steps.
const LIST_PX = 356;
const NARROW_PX = 880;
const STACK_PX = 600;

export function layoutFor(width: number): { narrow: boolean; stack: boolean } {
  const narrow = width < NARROW_PX;
  return { narrow, stack: (narrow ? width : width - LIST_PX) < STACK_PX };
}

// ---------------------------------------------------------------- pure helpers (tested)

export type KeyAction = "approve" | "discard" | "next" | "prev" | "pick";

interface KeyLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  target?: EventTarget | null;
}

function inEditable(target: EventTarget | null | undefined): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  return type !== "checkbox" && type !== "radio";
}

// Focus in a menu: its letters jump to an item and its arrows move inside it.
function inMenu(target: EventTarget | null | undefined): boolean {
  const el = target as HTMLElement | null;
  return typeof el?.closest === "function" && el.closest('[role="menu"]') !== null;
}

// A to approve, D to discard, ↑↓ (or K J) to move, X to pick the current row. Nothing with a
// modifier, while typing or from inside a menu.
export function keyAction(e: KeyLike): KeyAction | null {
  if (e.altKey || e.ctrlKey || e.metaKey || inEditable(e.target) || inMenu(e.target)) return null;
  switch (e.key) {
    case "a":
    case "A":
      return "approve";
    case "d":
    case "D":
      return "discard";
    case "ArrowDown":
    case "j":
    case "J":
      return "next";
    case "ArrowUp":
    case "k":
    case "K":
      return "prev";
    case "x":
    case "X":
      return "pick";
    default:
      return null;
  }
}

// Rows the list shows: the secondary of an add_merged pair rides on its primary.
export function rowsOf(
  groups: CandidateGroup[],
): Array<{ group: CandidateGroup; rows: CandidateRow[] }> {
  return groups
    .map((group) => ({ group, rows: group.candidates.filter((c) => !c.pair_of) }))
    .filter((g) => g.rows.length);
}

// "Si aprobás": add, add_merged and discard (approved anyway) enter as new cases, merge fuses,
// blocked stays out.
export function bulkCounts(rows: CandidateRow[]): {
  added: number;
  merged: number;
  blocked: number;
} {
  const out = { added: 0, merged: 0, blocked: 0 };
  for (const r of rows) {
    if (r.suggestion === "merge") out.merged++;
    else if (r.suggestion === "blocked") out.blocked++;
    else out.added++;
  }
  return out;
}

export function bulkSummaryParts(rows: CandidateRow[]): string[] {
  const n = bulkCounts(rows);
  const parts: string[] = [];
  if (n.added) parts.push(t("tests.review.sel.added", { count: n.added }));
  if (n.merged) parts.push(t("tests.review.sel.merged", { count: n.merged }));
  if (n.blocked) parts.push(t("tests.review.sel.blocked", { count: n.blocked }));
  return parts;
}

// Why an undo failed, in the tab's words: the daemon's catalog text is a lowercase clause.
export function undoErrorText(code: string | undefined, error: string | undefined): string {
  if (code === ERR.candidateUndoStale) return t("tests.review.undo_stale");
  const why = (error ?? "").trim().replace(/[.\s]+$/, "");
  return why ? t("tests.review.undo_failed_why", { why }) : t("tests.review.undo_failed");
}

// The data attributes that name a control across redraws, and the candidate's title.
const FOCUS_ATTRS = [
  "data-trv-act",
  "data-trv-move",
  "data-trv-back",
  "data-trv-title",
  "data-trv-focus",
];
const TITLE_SEL = '[data-trv-title=""]';

export function bulkToastText(s: BulkDecisionResponse["summary"]): string {
  const parts: string[] = [];
  if (s.added) parts.push(t("tests.review.bulk.added", { count: s.added }));
  if (s.merged) parts.push(t("tests.review.bulk.merged", { count: s.merged }));
  if (s.discarded) parts.push(t("tests.review.bulk.discarded", { count: s.discarded }));
  if (s.skipped) parts.push(t("tests.review.bulk.skipped", { count: s.skipped }));
  if (!parts.length) return t("tests.review.bulk.none");
  return t("tests.review.bulk.toast", { list: listOf(parts) });
}

export interface FootAction {
  action: DecisionAction | "record";
  label: string;
  primary?: boolean;
}

export function footActions(c: CandidateRow): FootAction[] {
  const discard: FootAction = { action: "discard", label: t("tests.review.act.discard") };
  switch (c.suggestion) {
    case "add":
      return [discard, { action: "approve", label: t("tests.review.act.approve"), primary: true }];
    case "merge":
      return [
        discard,
        { action: "add_new", label: t("tests.review.act.add_new") },
        {
          action: "merge",
          label: t("tests.review.act.merge", { key: c.merge_into?.key ?? "" }),
          primary: true,
        },
      ];
    case "add_merged":
      return [
        discard,
        { action: "separate", label: t("tests.review.act.separate") },
        { action: "approve_merged", label: t("tests.review.act.approve_merged"), primary: true },
      ];
    case "discard":
      return [
        { action: "approve", label: t("tests.review.act.approve_anyway") },
        { ...discard, primary: true },
      ];
    case "blocked":
      return [discard, { action: "record", label: t("tests.review.act.record"), primary: true }];
  }
}

const SUGGESTION: Record<
  CandidateSuggestion,
  { tone: BadgeTone; label: (c: CandidateRow) => string }
> = {
  add: { tone: "ok", label: () => t("tests.review.suggestion.add") },
  merge: {
    tone: "primary",
    label: (c) => t("tests.review.suggestion.merge", { key: c.merge_into?.key ?? "" }),
  },
  add_merged: { tone: "primary", label: () => t("tests.review.suggestion.add_merged") },
  discard: { tone: "danger", label: () => t("tests.review.suggestion.discard") },
  blocked: { tone: "warn", label: () => t("tests.review.suggestion.blocked") },
};

export function suggestionBadge(c: CandidateRow): string {
  const s = SUGGESTION[c.suggestion];
  return badgeHTML(s.label(c), s.tone, { shape: "pill", size: "sm" });
}

export function caseKeys(c: CandidateRow): string {
  return c.pair_keys?.length ? listOf(c.pair_keys) : c.test_case_key;
}

// ---------------------------------------------------------------- copy tables

const BAND: Record<
  CandidateSuggestion,
  { tone: BandTone; icon: string; title: (c: CandidateRow) => string }
> = {
  add: { tone: "ok", icon: "check", title: () => t("tests.review.band.add") },
  merge: {
    tone: "accent",
    icon: "≈", // i18n-ignore a glyph, not a word
    title: (c) => t("tests.review.band.merge", { key: c.merge_into?.key ?? "" }),
  },
  add_merged: { tone: "accent", icon: "≈", title: () => t("tests.review.band.add_merged") }, // i18n-ignore a glyph
  discard: { tone: "danger", icon: "x", title: () => t("tests.review.band.discard") },
  blocked: { tone: "warn", icon: "alert", title: () => t("tests.review.band.blocked") },
};

type Args = Record<string, string | number | string[]>;

const str = (a: Args, k: string): string => {
  const v = a[k];
  if (Array.isArray(v)) return listOf(v);
  return Object.hasOwn(a, k) ? String(v) : "";
};
const num = (a: Args, k: string): number => Number(a[k] ?? 0);

const REASON: Record<string, (a: Args) => string> = {
  main_passed: (a) =>
    t("tests.review.reason.main_passed", { passed: num(a, "passed"), total: num(a, "total") }),
  main_failed: (a) =>
    str(a, "check")
      ? t("tests.review.reason.main_failed_check", {
          failed: num(a, "total") - num(a, "passed"),
          total: num(a, "total"),
          check: str(a, "check"),
        })
      : t("tests.review.reason.main_failed", {
          failed: num(a, "total") - num(a, "passed"),
          total: num(a, "total"),
        }),
  main_not_run: (a) => {
    const why = str(a, "why");
    if (why === "no_sandbox") return t("tests.review.reason.not_run_no_sandbox");
    if (why === "not_merged") return t("tests.review.reason.not_run_not_merged");
    if (why === "no_init_script") return t("tests.review.reason.not_run_no_init_script");
    if (why === "no_preview_port") return t("tests.review.reason.not_run_no_preview_port");
    if (why === "sandbox_unavailable") return t("tests.review.reason.not_run_sandbox_unavailable");
    return t("tests.review.reason.not_run_sandbox_failed");
  },
  main_pending: () => t("tests.review.reason.main_pending"),
  same_as_library: (a) => t("tests.review.reason.same_as_library", { key: str(a, "key") }),
  same_as_candidate: (a) =>
    t("tests.review.reason.same_as_candidate", {
      test_case_key: str(a, "test_case_key"),
      task_key: str(a, "task_key"),
    }),
  pair_same_steps: (a) => t("tests.review.reason.pair_same_steps", { keys: str(a, "keys") }),
  no_recording: (a) => {
    const why = str(a, "why");
    if (why === "waived") return t("tests.review.reason.no_recording_waived");
    if (why === "blocked") return t("tests.review.reason.no_recording_blocked");
    return t("tests.review.reason.no_recording_no_take");
  },
};

export function reasonText(code: string, args: Args): string {
  return Object.hasOwn(REASON, code) ? REASON[code](args) : t("tests.review.reason.unknown");
}

const PROD_WHY: Record<string, (a: Record<string, string | number>) => string> = {
  read_only: () => t("tests.review.prod_reason.read_only"),
  writes: (a) =>
    t("tests.review.prod_reason.writes", {
      method: Object.hasOwn(a, "method") ? String(a.method) : "",
      path: Object.hasOwn(a, "path") ? String(a.path) : "",
    }),
  side_effect_step: () => t("tests.review.prod_reason.side_effect_step"),
  not_verified: () => t("tests.review.prod_reason.not_verified"),
};

export function prodReasonText(
  prodSafe: boolean,
  code: string,
  args: Record<string, string | number>,
): string {
  if (!Object.hasOwn(PROD_WHY, code)) return "";
  const why = PROD_WHY[code](args);
  return prodSafe
    ? t("tests.review.prod_reason.proposed_prod", { why })
    : t("tests.review.prod_reason.proposed_off_prod", { why });
}

// "Entra en {feature}, se suma a {cols} y corre {where}." split around its tokens; without a
// collection the Spanish verb takes its negative ("no se suma a ninguna colección").
export function howParts(hasCols: boolean): string[] {
  const marks = { feature: SLOT, cols: SLOT, where: SLOT };
  return hasCols
    ? tParts("tests.review.how.sentence", marks)
    : tParts("tests.review.how.sentence_no_cols", marks);
}

// The environments a case of the project can run on: the project's own among the collections'
// targets, or every target when it has none of its own (standalone environments only).
export function projectEnvs(envs: readonly EnvRef[]): EnvRef[] {
  const own = envs.filter((e) => e.kind === "project");
  return own.length ? own : [...envs];
}

// "Dónde corre" by name: "sólo en E2E example" for a case kept off production, "en E2E example y
// E2E prod" for one that may run there; neutral words while the names are unknown or the project
// has no environment on that side. offProdSub/withProdSub go under the menu items.
export function whereText(envs: readonly EnvRef[]): {
  offProd: string;
  withProd: string;
  offProdSub: string;
  withProdSub: string;
} {
  const off = envs.filter((e) => !e.is_production);
  const hasProd = envs.some((e) => e.is_production);
  const known = envs.length > 0;
  return {
    offProd: off.length
      ? t("tests.review.how.where_only", { envs: envList(off) })
      : t("tests.review.how.where_off_prod"),
    withProd: hasProd
      ? t("tests.review.how.where_on", { envs: envList(envs) })
      : t("tests.review.how.where_with_prod"),
    offProdSub: off.length ? envList(off) : known ? t("tests.review.how.no_off_prod_env") : "",
    withProdSub: hasProd ? envList(envs) : known ? t("tests.review.how.no_prod_env") : "",
  };
}

// "Entró a la biblioteca como EV-35." from the decision's message code, or from what was done.
export function decisionMessage(
  res: DecisionResponse,
  action: DecisionAction,
  row: CandidateRow,
): string {
  const args = res.message.args;
  const given = Object.hasOwn(args, "key") ? String(args.key) : "";
  const key = given || (res.case?.key ?? row.merge_into?.key ?? "");
  const code = res.message.code;
  if (code === "discarded" || (!code && action === "discard"))
    return t("tests.review.msg.discarded");
  if (code === "merged" || (!code && action === "merge"))
    return t("tests.review.msg.merged", { key });
  if (code === "approved_merged" || (!code && action === "approve_merged"))
    return t("tests.review.msg.approved_merged", { key });
  if (code === "separated" || (!code && action === "separate"))
    return t("tests.review.msg.separated");
  if (key) return t("tests.review.msg.approved", { key });
  return t("tests.review.msg.done");
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function clock(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// "hoy 10:05 y 10:40": one day label for runs of the same day.
export function runsWhen(ats: string[], now: Date = new Date()): string {
  const ds = ats.map((s) => new Date(s)).filter((d) => !isNaN(d.getTime()));
  if (!ds.length) return "";
  if (ds.every((d) => sameDay(d, ds[0]))) {
    const time = listOf(ds.map(clock));
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (sameDay(ds[0], now)) return t("tests.common.when.today", { time });
    if (sameDay(ds[0], yesterday)) return t("tests.common.when.yesterday", { time });
    const day = ds[0].toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" });
    return t("tests.common.when.day", { day, time });
  }
  return listOf(ats.map((s) => whenShort(s, now)));
}

// Band meta: "Pasó en main 2 de 2" + "hoy 10:05 y 10:40".
export function mainMeta(c: CandidateRow, now: Date = new Date()): string[] {
  switch (c.main_result) {
    case "pass":
      return [
        t("tests.review.main.passed", { passed: c.main_passed, total: c.main_total }),
        runsWhen(
          c.main_runs.map((r) => r.at),
          now,
        ),
      ];
    case "fail": {
      const failed = c.main_runs.filter((r) => r.outcome !== "pass");
      return [
        t("tests.review.main.failed", {
          failed: c.main_total - c.main_passed,
          total: c.main_total,
        }),
        runsWhen(
          (failed.length ? failed : c.main_runs).map((r) => r.at),
          now,
        ),
      ];
    }
    case "pending":
      return [t("tests.review.main.pending")];
    case "not_run":
      return [t("tests.review.main.none")];
  }
}

export function recordedText(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return "";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, now)) return t("tests.review.similar.recorded_today");
  if (sameDay(d, yesterday)) return t("tests.review.similar.recorded_yesterday");
  const day = d.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" });
  return t("tests.review.similar.recorded_on", { day });
}

// ---------------------------------------------------------------- mount

interface Edit {
  featureId: string;
  newFeature: string;
  collectionIds: string[];
  prodSafe: boolean;
}

interface Done {
  id: string;
  title: string;
  kind: "added" | "merged" | "discarded";
  key: string;
}

function doneOf(row: CandidateRow, ref?: KeyRef | null): Done {
  if (row.state === "merged")
    return {
      id: row.id,
      title: row.title,
      kind: "merged",
      key: row.merge_into?.key ?? ref?.key ?? row.result_case?.key ?? "",
    };
  if (row.state === "approved")
    return {
      id: row.id,
      title: row.title,
      kind: "added",
      key: ref?.key ?? row.result_case?.key ?? "",
    };
  return { id: row.id, title: row.title, kind: "discarded", key: "" };
}

// The newest recording of the test case in its task: what the candidate's take came from. Shown
// while main has not run, so the reviewer can watch what enters the library. vtt is the run's
// chapters file (one cue per step), "" when it has none.
export function taskRunVideo(
  cases: readonly TestCase[],
  testCaseId: string,
): { video: string; vtt: string } {
  const runs = cases.find((c) => c.id === testCaseId)?.runs ?? [];
  const newest = [...runs]
    .filter((r) => r.video_attachment_id)
    .sort((a, b) => (a.ran_at < b.ran_at ? 1 : a.ran_at > b.ran_at ? -1 : 0));
  return { video: newest[0]?.video_attachment_id ?? "", vtt: newest[0]?.vtt_attachment_id ?? "" };
}

// What a step's chapter title shares with the step. thulu-browser titles a chapter with the take
// step's label, else with a phrase around its URL, target name or key ('Tocar "Learn more"'); the
// step view of an unlabeled take step reads "<kind> <value>" (evidence.stepLabel), so the value
// (the name inside a target, the first 45 characters of a long one) is what both carry.
export function stepHint(s: Pick<StepView, "kind" | "label">): string {
  const label = s.label.trim();
  if (!s.kind || !label.startsWith(`${s.kind} `)) return label;
  const value = label.slice(s.kind.length + 1).trim();
  const m = /name="((?:[^"\\]|\\.)*)"/.exec(value) ?? /^text="((?:[^"\\]|\\.)*)"$/.exec(value);
  if (m) return m[1];
  return value.length > 48 ? value.slice(0, 45) : value;
}

// One take step as the chapters file can name it: the step view it folds into (null for the kinds
// the case page drops), its label and the other words its chapter title can carry.
export interface TakeMark {
  view: number | null;
  label: string;
  names: string[];
}

// internal/evidence/steps.go layoutSteps: these kinds get no step view, and these fold into the
// action before them (or open the first view when nothing came before).
const DROPPED_KINDS = new Set(["note", "beat", "hold", "viewport"]);
const FOLDED_KINDS = new Set(["verify", "a11y", "shot"]);

// The take's steps in order, each with the step view it lands on, laid out as the case page does;
// null when the take has no steps list.
export function takeMarks(take: unknown): TakeMark[] | null {
  const raw = take && typeof take === "object" ? (take as { steps?: unknown }).steps : undefined;
  if (!Array.isArray(raw)) return null;
  let views = 0;
  return raw.map((item: unknown) => {
    const st = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
    const kind = str(st.kind);
    let view: number | null = null;
    if (!DROPPED_KINDS.has(kind)) {
      if (!FOLDED_KINDS.has(kind) || views === 0) views++;
      view = views - 1;
    }
    const shot = (st.shot && typeof st.shot === "object" ? st.shot : {}) as Record<string, unknown>;
    const target = str(st.target);
    const names = [
      str(st.text),
      str(shot.title),
      str(shot.name),
      str(st.case),
      target ? stepHint({ kind, label: `${kind} ${target}` }) : "",
      str(st.url),
      str(st.key),
      str(st.url_part),
      str(st.flow),
    ].filter((n) => n !== "");
    return { view, label: str(st.label), names };
  });
}

// Without the take: the step views and their checks, which carry the same labels.
function viewMarks(steps: readonly StepView[]): TakeMark[] {
  return steps.flatMap((s, i) => [
    { view: i, label: s.label.trim(), names: [stepHint(s)] },
    ...s.checks.map((c) => ({ view: i, label: c.label.trim(), names: [] })),
  ]);
}

// The runner's fallback title for a take step with no label and no words of its own ("Step 3",
// "Paso 3", one-based), and the waiting tag it appends to a title (" · ⏱ 1.2 s").
const STEP_TITLE = /^(?:step|paso)\s+(\d+)$/i;
const WAIT_TAG = " · ⏱";

// The take step a chapter belongs to, searching forward from `from`; -1 when its title names none.
// A title that is a take step's own label, or the runner's "Step n" for an unlabeled step n, names
// that step; else the first step whose target, case, URL or text the title carries.
export function chapterStep(
  title: string,
  marks: readonly TakeMark[],
  from: number,
  byIndex: boolean,
): number {
  const cut = title.indexOf(WAIT_TAG);
  const t = (cut >= 0 ? title.slice(0, cut) : title).trim().toLowerCase();
  if (!t) return -1;
  const n = byIndex ? STEP_TITLE.exec(t) : null;
  if (n) {
    const at = Number(n[1]) - 1;
    if (at >= from && at < marks.length && !marks[at].label) return at;
  }
  for (let k = from; k < marks.length; k++) if (marks[k].label.toLowerCase() === t) return k;
  for (let k = from; k < marks.length; k++) {
    const m = marks[k];
    const words = m.label ? [m.label, ...m.names] : m.names;
    if (words.some((w) => w.length > 1 && t.includes(w.toLowerCase()))) return k;
  }
  return -1;
}

// The task run's chapters placed on the take's steps. The chapters file has one cue per take step
// that filmed (checks, shots and notes included) and no step numbers, while the step views fold
// checks and shots into the action before them and drop notes: cue i is neither step i nor take
// step i. Each cue goes to the take step it names (chapterStep, in take order) and from there to
// that step's view; a cue that names none, or names a dropped step (a note), stays with the view of
// the cue before it. Without a take whose layout matches the views, the views' own labels stand in.
// A step starts at its first cue and ends where the next step starts; one no cue names keeps null
// times.
export function timeSteps(
  steps: readonly StepView[],
  chapters: readonly Chapter[],
  take?: unknown,
): StepView[] {
  const fromTake = takeMarks(take);
  const viewCount = (fromTake ?? []).reduce(
    (n, m) => (m.view === null ? n : Math.max(n, m.view + 1)),
    0,
  );
  const byTake = fromTake !== null && viewCount === steps.length;
  const marks = fromTake !== null && byTake ? fromTake : viewMarks(steps);
  const owner: number[] = [];
  let cursor = 0;
  let view = 0;
  for (const ch of chapters) {
    const at = chapterStep(ch.title, marks, cursor, byTake);
    if (at >= 0) {
      cursor = at + 1;
      view = marks[at].view ?? view;
    }
    owner.push(view);
  }
  const ms = (j: number): number | null =>
    j >= 0 ? Math.round((chapters[j]?.start ?? 0) * 1000) : null;
  return steps.map((s, i) => {
    const first = owner.indexOf(i);
    return {
      ...s,
      start_ms: s.start_ms ?? ms(first),
      end_ms: s.end_ms ?? (first >= 0 ? ms(owner.findIndex((v) => v > i)) : null),
    };
  });
}

// The steps a candidate shows and whether a run says how their checks went. Without a main run
// (or for a blocked one, from its text) nothing does: checks read "–", never "no se llegó"; and
// the steps of a case that passed in its task are not greyed out.
// chapters: the task run's chapters (timeSteps), used when main has not run.
export function candidateSteps(
  row: Pick<CandidateRow, "suggestion">,
  d: CandidateDetailResponse,
  textSteps: () => StepView[],
  chapters: readonly Chapter[] = [],
): { steps: StepView[]; noVerdicts: boolean; blocked: boolean } {
  const page = d.page;
  if (row.suggestion === "blocked" || !page)
    return { steps: textSteps(), noVerdicts: true, blocked: true };
  if (page.selected) return { steps: page.selected.steps, noVerdicts: false, blocked: false };
  return {
    steps: timeSteps(
      (page.steps ?? []).map((s) => ({ ...s, ran: true })),
      chapters,
      page.case.take,
    ),
    noVerdicts: true,
    blocked: false,
  };
}

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  let groups: CandidateGroup[] = [];
  let done: Done[] = [];
  // The decision toasts still up, by the candidates they undo: an undo from "Revisados ahora"
  // closes the toast whose decisions are all undone, so its Deshacer does not linger.
  const undoToasts = new Set<{ ids: string[]; ctl: AbortController }>();
  let phase: "loading" | "ready" | "error" = "loading";
  let loadErr: unknown = null;
  let stale = false;
  let cur: string | null = null;
  let routeCandidate = ctx.route.params.get("candidate") ?? "";
  const picks = new Set<string>();
  const details = new Map<string, CandidateDetailResponse>();
  // Candidate id → its task run's video ("" when it has none) and its chapters.
  const taskVideos = new Map<string, { video: string; chapters: Chapter[] }>();
  const detailErr = new Map<string, string>();
  const edits = new Map<string, Edit>();
  let features: Feature[] | null = null;
  let cols: Collection[] = [];
  // Whole-library collections: they run every library case, so an approved case runs there too.
  let allCols: string[] = [];
  let envs: EnvRef[] = [];
  let busy: { id: string; action: DecisionAction | BulkAction } | null = null;
  let footError = "";
  let focusWant = "";
  // Why the candidate shown is not the one candidate= named (settleRoute).
  let linkNote: "" | "decided" | "missing" = "";
  let doneOpen = false;
  let step = 0;
  let scrollNext = false;
  let detailCtl: AbortController | null = null;
  let howCtl: AbortController | null = null;
  const handles = new Map<string, MenuHandle>();
  let fit: { narrow: boolean; stack: boolean } | null = null;

  // A call, not the property: TypeScript would keep the narrowing across an await.
  const gone = (): boolean => ctx.signal.aborted;
  const allowed = (): boolean => ctx.isPerson && ctx.canWrite;
  const denyTitle = (): string | undefined =>
    !ctx.isPerson
      ? t("tests.common.person_only")
      : !ctx.canWrite
        ? t("tests.review.need_write")
        : undefined;

  ctx.signal.addEventListener("abort", () => {
    detailCtl?.abort();
    howCtl?.abort();
  });

  // ---------------------------------------------------------------- data

  function flat(): CandidateRow[] {
    return rowsOf(groups).flatMap((g) => g.rows);
  }

  function rowById(id: string | null): CandidateRow | undefined {
    if (!id) return undefined;
    for (const g of groups) for (const c of g.candidates) if (c.id === id) return c;
    return undefined;
  }

  function groupOf(id: string): CandidateGroup | undefined {
    return groups.find((g) => g.candidates.some((c) => c.id === id));
  }

  // decidedToo: read the decided ones again too (someone else decided one).
  async function load(silent = false, decidedToo = false): Promise<void> {
    try {
      const [pending, decided] = await Promise.all([
        listCandidates(ctx.projectId, "pending"),
        phase === "ready" && !decidedToo ? null : listCandidates(ctx.projectId, "decided"),
      ]);
      if (ctx.signal.aborted) return;
      groups = pending.groups;
      if (decided) {
        const mine = new Set(done.map((d) => d.id));
        done = [
          ...decided.groups.flatMap((g) =>
            g.candidates.filter((c) => !c.pair_of && !mine.has(c.id)).map((c) => doneOf(c)),
          ),
          ...done,
        ];
      }
      phase = "ready";
      stale = false;
      for (const id of [...picks]) if (!rowById(id)) picks.delete(id);
      ctx.setTabCount("review", flat().length);
    } catch (err) {
      if (ctx.signal.aborted) return;
      if (phase === "ready") stale = true;
      else {
        phase = "error";
        loadErr = err;
      }
      if (silent) return void renderList();
    }
    if (!cur || !rowById(cur)) {
      const want =
        routeCandidate !== "" ? routeCandidate : (ctx.takeHandoff("reviewCandidate") ?? "");
      cur = want && rowById(want) ? want : (flat()[0]?.id ?? null);
    }
    settleRoute();
    renderAll();
  }

  // A candidate= that is not pending (decided, expired, mistyped) shows another one instead: the
  // URL is replaced with the one shown, and a note says why.
  function settleRoute(): void {
    if (routeCandidate === "" || rowById(routeCandidate)) return;
    linkNote = done.some((d) => d.id === routeCandidate) ? "decided" : "missing";
    routeCandidate = cur ?? "";
    ctx.go({ tab: "review", params: cur ? { candidate: cur } : {} }, { replace: true });
  }

  async function loadDetail(id: string): Promise<void> {
    if (details.has(id)) return;
    try {
      const d = await getCandidate(id);
      if (ctx.signal.aborted) return;
      if (d.page && !d.page.selected && d.candidate.suggestion !== "blocked") {
        const run = await loadTaskVideo(d.candidate);
        if (gone()) return;
        taskVideos.set(id, run);
      }
      details.set(id, d);
      detailErr.delete(id);
    } catch (err) {
      detailErr.set(id, errorText(err));
    }
    if (cur === id) renderDetail();
  }

  // The task's test cases (an existing route) for the run the take came from, and its chapters
  // for the step times; none on error (a missing chapters file only loses the times).
  async function loadTaskVideo(c: CandidateRow): Promise<{ video: string; chapters: Chapter[] }> {
    try {
      const cases = await api.get<TestCase[]>(`/tasks/${encodeURIComponent(c.task_id)}/test-cases`);
      const run = taskRunVideo(cases, c.test_case_id);
      const vtt =
        run.video && run.vtt
          ? await api.getText(`/task-attachments/${encodeURIComponent(run.vtt)}`).catch(() => "")
          : "";
      return { video: run.video, chapters: vtt ? parseChapters(vtt) : [] };
    } catch {
      return { video: "", chapters: [] };
    }
  }

  const chaptersOf = (id: string): Chapter[] => taskVideos.get(id)?.chapters ?? [];

  // Features, the collections of picked cases and the environments the project's collections run
  // on (they name where the case runs).
  async function loadMenus(): Promise<void> {
    if (features) return;
    try {
      const [fs, cs] = await Promise.all([
        listFeatures(ctx.projectId),
        listCollections(ctx.projectId, ctx.tz),
      ]);
      features = fs.features;
      const byPos = [...cs.collections].sort((a, b) => a.position - b.position);
      cols = byPos.filter((c) => c.mode === "pick");
      allCols = byPos.filter((c) => c.mode === "all").map((c) => c.name);
      envs = projectEnvs(cs.environments);
    } catch {
      features = [];
    }
    if (!ctx.signal.aborted) renderHow();
  }

  function editOf(id: string): Edit | null {
    const d = details.get(id);
    if (!d) return null;
    let e = edits.get(id);
    if (!e) {
      const p = d.candidate.proposal;
      e = {
        featureId: p.feature_id,
        newFeature: "",
        collectionIds: [...p.collection_ids],
        prodSafe: p.prod_safe,
      };
      edits.set(id, e);
    }
    return e;
  }

  // ---------------------------------------------------------------- actions

  function select(id: string, o: { scroll?: boolean } = {}): void {
    if (!rowById(id)) return;
    cur = id;
    step = 0;
    footError = "";
    linkNote = "";
    scrollNext = !!o.scroll;
    const phone = isPhone();
    routeCandidate = id;
    ctx.go({ tab: "review", params: { candidate: id } }, { replace: !phone });
    renderAll();
    if (phone) window.scrollTo(0, 0);
  }

  function nextAfter(id: string, gone: Set<string>): string | null {
    const list = flat();
    const at = list.findIndex((r) => r.id === id);
    const after = list.slice(at + 1).find((r) => !gone.has(r.id));
    return after?.id ?? list.find((r) => !gone.has(r.id))?.id ?? null;
  }

  // Drop decided rows (and their pair secondaries) at once; the background reload confirms.
  function dropLocal(ids: Set<string>): void {
    groups = groups
      .map((g) => ({
        ...g,
        candidates: g.candidates.filter((c) => !ids.has(c.id) && !ids.has(c.pair_of)),
      }))
      .filter((g) => g.candidates.length);
    for (const id of ids) picks.delete(id);
    ctx.setTabCount("review", flat().length);
  }

  function decisionBody(id: string, action: DecisionAction): Decision {
    const body: Decision = { action };
    if (action === "merge" || action === "discard") return body;
    const e = edits.get(id);
    if (!e) return body;
    if (e.newFeature) body.new_feature_name = e.newFeature;
    else body.feature_id = e.featureId;
    body.collection_ids = [...e.collectionIds];
    body.prod_safe = e.prodSafe;
    return body;
  }

  async function decide(id: string, action: DecisionAction): Promise<void> {
    const row = rowById(id);
    if (!row || busy || !allowed()) return;
    // Focus goes to the next candidate: its same foot action when the decision came from the foot.
    const act = document.activeElement?.getAttribute("data-trv-act");
    focusWant =
      act && host.contains(document.activeElement) ? `[data-trv-act="${act}"]` : TITLE_SEL;
    busy = { id, action };
    footError = "";
    renderFoot();
    try {
      const res = await decideCandidate(id, decisionBody(id, action));
      const gone = new Set([id]);
      const next =
        res.next_id && res.next_id !== id && rowById(res.next_id)
          ? res.next_id
          : nextAfter(id, gone);
      done = [doneOf(res.candidate, res.case), ...done.filter((d) => d.id !== id)];
      dropLocal(gone);
      edits.delete(id);
      busy = null;
      linkNote = "";
      cur = next;
      step = 0;
      scrollNext = true;
      routeCandidate = next ?? "";
      ctx.go({ tab: "review", params: next ? { candidate: next } : {} }, { replace: true });
      undoableToast(decisionMessage(res, action, row), [id]);
      if (res.dropped_checks.length)
        ctx.toast(
          t("tests.review.msg.dropped_checks", {
            count: res.dropped_checks.length,
            checks: listOf(res.dropped_checks),
          }),
          "warn",
        );
      ctx.collections.invalidate();
      ctx.refreshCounts?.();
      renderAll();
      void load(true);
    } catch (err) {
      busy = null;
      if (errorCode(err) === ERR.candidateDecided) return void decidedElsewhere(id);
      footError = errorText(err);
      renderFoot();
    }
  }

  // Someone decided the candidate in another tab or through the API: it leaves the list, the view
  // moves on as after a decision of this tab, and the reload brings what they decided.
  function decidedElsewhere(id: string): void {
    const next = nextAfter(id, new Set([id]));
    dropLocal(new Set([id]));
    edits.delete(id);
    linkNote = "";
    cur = next;
    step = 0;
    scrollNext = true;
    routeCandidate = next ?? "";
    ctx.go({ tab: "review", params: next ? { candidate: next } : {} }, { replace: true });
    ctx.toast(t("tests.review.msg.decided_elsewhere"), "info");
    ctx.refreshCounts?.();
    renderAll();
    void load(true, true);
  }

  async function decideBulk(action: BulkAction): Promise<void> {
    if (busy || !allowed() || !picks.size) return;
    const ids = flat()
      .map((r) => r.id)
      .filter((id) => picks.has(id));
    busy = { id: "", action };
    renderList();
    try {
      const res = await decideCandidates(ids, action);
      const ok = res.results.filter((r) => r.ok);
      // Decided meanwhile by someone else: off the list too, and not a failure of this one.
      const elsewhere = res.results.filter((r) => !r.ok && r.code === ERR.candidateDecided);
      const gone = new Set([...ok, ...elsewhere].map((r) => r.id));
      const firstFail = res.results.find(
        (r) =>
          !r.ok && r.code && r.code !== ERR.candidateNoRecording && r.code !== ERR.candidateDecided,
      );
      for (const r of ok) {
        const row = rowById(r.id);
        if (!row) continue;
        const kind: Done["kind"] =
          r.action === "discard" ? "discarded" : r.action === "merge" ? "merged" : "added";
        done = [
          {
            id: row.id,
            title: row.title,
            kind,
            key: kind === "merged" ? (row.merge_into?.key ?? "") : (r.case?.key ?? ""),
          },
          ...done.filter((d) => d.id !== row.id),
        ];
      }
      const next = cur && gone.has(cur) ? nextAfter(cur, gone) : cur;
      dropLocal(gone);
      picks.clear();
      busy = null;
      cur = next;
      if (routeCandidate && gone.has(routeCandidate)) {
        routeCandidate = next ?? "";
        ctx.go({ tab: "review", params: next ? { candidate: next } : {} }, { replace: true });
      }
      const okIds = ok.map((r) => r.id);
      if (okIds.length) undoableToast(bulkToastText(res.summary), okIds);
      else ctx.toast(bulkToastText(res.summary), "info");
      if (elsewhere.length)
        ctx.toast(t("tests.review.bulk.decided_elsewhere", { count: elsewhere.length }), "info");
      if (firstFail) ctx.toast(firstFail.error ?? t("tests.review.bulk.some_failed"), "err");
      ctx.collections.invalidate();
      ctx.refreshCounts?.();
      renderAll();
      void load(true, elsewhere.length > 0);
    } catch (err) {
      busy = null;
      ctx.toast(errorText(err), "err");
      renderList();
    }
  }

  function undoableToast(msg: string, ids: string[]): void {
    const entry = { ids, ctl: new AbortController() };
    undoToasts.add(entry);
    ctx.undoToast(msg, () => undoFromToast(ids), entry.ctl.signal);
  }

  // Closes the toasts with nothing left to undo.
  function dismissUndone(): void {
    for (const entry of undoToasts) {
      if (entry.ids.some((id) => done.some((d) => d.id === id))) continue;
      entry.ctl.abort();
      undoToasts.delete(entry);
    }
  }

  // Deshacer of a decision toast: the toast outlives an undo from "Revisados ahora", so it only
  // undoes what this tab still lists as decided, and says so when nothing is left.
  function undoFromToast(ids: string[]): Promise<void> {
    const left = ids.filter((id) => done.some((d) => d.id === id));
    if (!left.length) {
      ctx.toast(t("tests.review.msg.already_undone"), "info");
      return Promise.resolve();
    }
    return undo(left);
  }

  async function undo(ids: string[]): Promise<void> {
    const res = await undoCandidates(ids);
    const back = res.results.filter((r) => r.ok).map((r) => r.id);
    done = done.filter((d) => !back.includes(d.id));
    ctx.collections.invalidate();
    ctx.refreshCounts?.();
    await load(true);
    // Undone meanwhile in another tab: the daemon refuses it as stale, but it is pending again.
    const pendingAgain = res.results.filter((r) => !r.ok && rowById(r.id)).map((r) => r.id);
    done = done.filter((d) => !pendingAgain.includes(d.id));
    dismissUndone();
    const first = back[0] ?? pendingAgain[0];
    if (first && rowById(first)) {
      cur = first;
      step = 0;
      routeCandidate = first;
      focusWant = TITLE_SEL;
      ctx.go({ tab: "review", params: { candidate: first } }, { replace: true });
      renderAll();
    }
    const bad = res.results.find((r) => !r.ok && !pendingAgain.includes(r.id));
    if (bad) throw new Error(undoErrorText(bad.code, bad.error));
    if (pendingAgain.length && !back.length)
      ctx.toast(t("tests.review.msg.already_undone"), "info");
  }

  function record(id: string): void {
    const row = rowById(id);
    if (!row) return;
    ctx.go({ view: "new", params: { from_task: row.task_id, from_tc: row.test_case_id } });
  }

  function run(action: FootAction["action"]): void {
    if (!cur) return;
    if (action === "record") record(cur);
    else void decide(cur, action);
  }

  // ---------------------------------------------------------------- render

  // List or detail, not both (layoutFor; the media query until the tab has been measured).
  function isPhone(): boolean {
    if (fit) return fit.narrow;
    return typeof window.matchMedia === "function" && window.matchMedia(PHONE).matches;
  }

  function fitClasses(): string {
    if (!fit) return "";
    return `${fit.narrow ? " trv-narrow" : ""}${fit.stack ? " trv-stack" : ""}`;
  }

  const sizer =
    typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => {
          const width = entries[0]?.contentRect.width ?? 0;
          if (!width) return;
          const next = layoutFor(width);
          if (fit?.narrow === next.narrow && fit.stack === next.stack) return;
          fit = next;
          const w = host.querySelector<HTMLElement>(".trv-w");
          w?.classList.toggle("trv-narrow", next.narrow);
          w?.classList.toggle("trv-stack", next.stack);
        })
      : null;
  sizer?.observe(host);
  ctx.signal.addEventListener("abort", () => sizer?.disconnect());

  // Focus across redraws. Each redraw replaces the elements, so what had focus is found again by
  // its data attribute; focusWant is where focus goes next when the element that had it is gone
  // (the decided candidate's foot, a toast's Deshacer). A foot action of the next candidate stands
  // in for the one used, else its title; while a decision is in flight the foot is disabled and
  // focus waits for it.
  function focusSel(): string {
    const a = document.activeElement;
    if (!(a instanceof HTMLElement) || !host.contains(a)) return "";
    for (const attr of FOCUS_ATTRS)
      if (a.hasAttribute(attr)) return `[${attr}="${a.getAttribute(attr) ?? ""}"]`;
    return "";
  }

  function redraw(paint: () => void): void {
    const was = focusSel();
    const want = focusWant;
    paint();
    if (!was && !want) return;
    const a = document.activeElement;
    const lost = !a || a === document.body || !a.isConnected;
    if (!lost && host.contains(a)) {
      focusWant = "";
      return;
    }
    // Focus moved out of the tab on purpose (a menu, the search box): leave it there.
    if (!lost && !was && !a.closest("#toast-stack")) return;
    for (const sel of [was, want]) {
      const el = sel ? host.querySelector<HTMLElement>(sel) : null;
      if (el && !(el as HTMLButtonElement).disabled) {
        el.focus();
        focusWant = "";
        return;
      }
    }
    if (busy) {
      focusWant = want || was;
      return;
    }
    if ([was, want].some((sel) => /^\[data-trv-(act|move|title)/.test(sel)))
      host.querySelector<HTMLElement>(TITLE_SEL)?.focus();
    focusWant = "";
  }

  function renderAll(): void {
    redraw(paintAll);
  }

  function renderDetail(): void {
    redraw(paintDetail);
  }

  function renderFoot(): void {
    redraw(paintFoot);
  }

  function paintAll(): void {
    if (ctx.signal.aborted) return;
    if (phase === "loading") {
      host.innerHTML = loadingHTML("rows");
      return;
    }
    if (phase === "error") {
      host.innerHTML = loadErrorHTML(loadErr, "data-trv-retry");
      return;
    }
    const rows = flat();
    const tasks = rowsOf(groups).length;
    const intro = rows.length
      ? `<p class="trv-intro">${esc(
          t("tests.review.intro", {
            candidates: t("tests.review.intro_candidates", { count: rows.length }),
            tasks: t("tests.review.intro_tasks", { count: tasks }),
          }),
        )}</p>`
      : "";
    const person = !ctx.isPerson
      ? calloutHTML({ tone: "info", body: t("tests.common.person_only"), cls: "trv-callout" })
      : "";
    const note = linkNote
      ? calloutHTML({
          tone: "info",
          body:
            (linkNote === "decided"
              ? t("tests.review.link.decided")
              : t("tests.review.link.missing")) + (cur ? ` ${t("tests.review.link.showing")}` : ""),
          cls: "trv-callout",
          attrs: { "data-trv-link-note": "" },
        })
      : "";
    const det = routeCandidate && rowById(routeCandidate) ? " trv-det" : "";
    host.innerHTML =
      `${stale ? staleHTML() : ""}${intro}${person}${note}` +
      `<div class="trv-w${det}${fitClasses()}"><div class="trv-list" data-trv-list></div><div class="trv-detail" data-trv-detail></div></div>`;
    renderList();
    renderDetail();
  }

  function renderList(): void {
    const box = host.querySelector<HTMLElement>("[data-trv-list]");
    if (!box) return;
    const scroller = box.querySelector<HTMLElement>(".trv-ls");
    const top = scroller?.scrollTop ?? 0;
    const focusKey = document.activeElement?.getAttribute("data-trv-focus") ?? "";
    box.innerHTML = listHTML();
    applyIndeterminate(box);
    const again = box.querySelector<HTMLElement>(".trv-ls");
    if (again) {
      again.scrollTop = top;
      if (scrollNext) {
        const row = again.querySelector<HTMLElement>(".trv-row-cur");
        if (row && "scrollIntoView" in row) row.scrollIntoView({ block: "nearest" });
        scrollNext = false;
      }
    }
    if (focusKey && box.contains(document.activeElement) === false) {
      box.querySelector<HTMLElement>(`[data-trv-focus="${focusKey}"]`)?.focus();
    }
  }

  function listHTML(): string {
    const rows = flat();
    const picked = rows.filter((r) => picks.has(r.id));
    const recs = rows.filter((r) => r.recommended);
    const off = !allowed();
    const offTitle = denyTitle();
    let head: string;
    if (picked.length) {
      const all = picked.length === rows.length;
      const box = `<input${attrsHTML({
        type: "checkbox",
        class: "check-input",
        "data-trv-all": "",
        "data-trv-focus": "all",
        "aria-label": t("tests.review.list.pick_all"),
        checked: all,
        "data-tp-ind": all ? undefined : "",
      })}>`;
      const busyBulk = busy && !busy.id ? busy.action : null;
      const everyBlocked = picked.every((r) => r.suggestion === "blocked");
      const actions =
        buttonHTML({
          label:
            busyBulk === "discard"
              ? t("tests.review.act.discarding")
              : t("tests.review.act.discard"),
          size: "sm",
          disabled: off || !!busy,
          title: offTitle,
          attrs: { "data-trv-bulk": "discard", "data-trv-focus": "bulk-discard" },
        }) +
        buttonHTML({
          label:
            busyBulk === "approve"
              ? t("tests.review.act.approving")
              : t("tests.review.act.approve"),
          size: "sm",
          variant: "primary",
          disabled: off || !!busy || everyBlocked,
          title: offTitle ?? (everyBlocked ? t("tests.review.list.all_blocked") : undefined),
          attrs: { "data-trv-bulk": "approve", "data-trv-focus": "bulk-approve" },
        });
      const parts = bulkSummaryParts(picked);
      head =
        actionBarHTML({
          label: t("tests.review.list.picked", { count: picked.length }),
          leadHTML: box,
          actionsHTML: actions,
          cls: "trv-bar",
        }) +
        `<p class="trv-sum"><span class="trv-sum-lead">${esc(t("tests.review.sel.lead"))}</span> ` +
        `<span class="trv-sum-parts">${parts.map((p) => `<span>${esc(p)}</span>`).join("")}</span> ` +
        buttonHTML({
          label: t("tests.common.cancel"),
          variant: "link",
          attrs: { "data-trv-clear": "", "data-trv-focus": "clear" },
        }) +
        `</p>`;
    } else {
      head =
        `<div class="trv-lh"><input${attrsHTML({
          type: "checkbox",
          class: "check-input",
          "data-trv-all": "",
          "data-trv-focus": "all",
          "aria-label": t("tests.review.list.pick_all"),
          disabled: !rows.length,
        })}>` +
        `<b class="trv-lh-count">${esc(t("tests.review.list.pending", { count: rows.length }))}</b>` +
        (recs.length
          ? buttonHTML({
              label: t("tests.review.list.pick_recommended", { count: recs.length }),
              variant: "link",
              attrs: { "data-trv-rec": "", "data-trv-focus": "rec" },
            })
          : "") +
        `</div>`;
    }
    const list = rowsOf(groups)
      .map(({ group, rows: rs }) => {
        const gh = `<div class="trv-g"><span class="mono">${esc(group.task.key)}</span><span>${esc(group.task.title)}</span></div>`;
        return gh + rs.map(rowHTML).join("");
      })
      .join("");
    const empty = rows.length
      ? ""
      : emptyStateHTML({
          size: "sm",
          title: t("tests.review.empty.title"),
          body: t("tests.review.empty.body"),
          cls: "trv-empty",
        });
    return `${head}<div class="trv-ls">${list}${empty}${doneHTML()}</div>`;
  }

  function rowHTML(r: CandidateRow): string {
    const on = picks.has(r.id);
    const isCur = cur === r.id;
    const cls = ["trv-row", isCur && "trv-row-cur", on && "trv-row-on"].filter(Boolean).join(" ");
    return (
      `<div class="${cls}"><input${attrsHTML({
        type: "checkbox",
        class: "check-input",
        "data-trv-pick": r.id,
        "data-trv-focus": `pick:${r.id}`,
        "aria-label": t("tests.review.list.pick_one", { title: r.title }),
        checked: on,
      })}>` +
      `<button${attrsHTML({
        type: "button",
        class: "trv-rowb",
        "data-trv-open": r.id,
        "data-trv-focus": `open:${r.id}`,
        "aria-current": isCur ? "true" : undefined,
      })}><span class="trv-row-title">${esc(r.title)}</span>` +
      `<span class="trv-row-meta">${suggestionBadge(r)}<span class="mono">${esc(caseKeys(r))}</span></span></button></div>`
    );
  }

  function doneHTML(): string {
    if (!done.length) return "";
    const LOOK: Record<Done["kind"], (d: Done) => string> = {
      added: (d) =>
        badgeHTML(t("tests.review.done.added", { key: d.key }), "ok", {
          shape: "pill",
          size: "sm",
        }),
      merged: (d) =>
        badgeHTML(t("tests.review.done.merged", { key: d.key }), "primary", {
          shape: "pill",
          size: "sm",
        }),
      discarded: () =>
        badgeHTML(t("tests.review.done.discarded"), "neutral", { shape: "pill", size: "sm" }),
    };
    const lines = done
      .map(
        (d) =>
          `<div class="trv-dn"><span class="trv-dn-title">${esc(d.title)}</span>` +
          buttonHTML({
            label: t("tests.common.undo"),
            variant: "link",
            disabled: !allowed(),
            title: denyTitle(),
            attrs: {
              "data-trv-undo": d.id,
              "aria-label": t("tests.review.done.undo_aria", { title: d.title }),
            },
          }) +
          `${LOOK[d.kind](d)}</div>`,
      )
      .join("");
    return disclosureHTML({
      variant: "row",
      open: doneOpen,
      summaryHTML: `<span class="trv-done-sum"><span>${esc(t("tests.review.done.title"))}</span><span>${done.length}</span></span>`,
      bodyHTML: lines,
      cls: "trv-done",
      attrs: { "data-trv-done": "" },
    });
  }

  function paintDetail(): void {
    const box = host.querySelector<HTMLElement>("[data-trv-detail]");
    if (!box) return;
    detailCtl?.abort();
    detailCtl = new AbortController();
    const row = rowById(cur);
    if (!row) {
      box.innerHTML = `<div class="trv-card">${emptyStateHTML({
        size: "block",
        title: t("tests.review.detail_empty.title"),
        body: t("tests.review.detail_empty.body"),
      })}</div>`;
      return;
    }
    const d = details.get(row.id);
    const err = detailErr.get(row.id);
    const list = flat();
    const idx = list.findIndex((r) => r.id === row.id);
    const nav =
      `<div class="trv-nav"><span class="trv-back">${buttonHTML({
        label: t("tests.review.nav.list"),
        icon: "chevron-left",
        size: "sm",
        attrs: { "data-trv-back": "" },
      })}</span>` +
      `<span class="trv-pos">${esc(t("tests.review.nav.position", { n: idx + 1, count: list.length }))}</span>` +
      `<span class="trv-arrows">` +
      buttonHTML({
        label: t("tests.review.nav.prev"),
        iconOnly: true,
        icon: "chevron-left",
        size: "sm",
        disabled: idx <= 0,
        attrs: { "data-trv-move": "-1" },
      }) +
      buttonHTML({
        label: t("tests.review.nav.next"),
        iconOnly: true,
        icon: "chevron-right",
        size: "sm",
        disabled: idx >= list.length - 1,
        attrs: { "data-trv-move": "1" },
      }) +
      `</span></div>`;
    const group = groupOf(row.id);
    const eyebrow =
      `<p class="trv-eyebrow">` +
      (group
        ? `<span><a class="mono" href="${esc(taskHref(group.task.id, group.task.board_id))}">${esc(group.task.key)}</a></span>`
        : "") +
      `<span>${esc(caseKeys(row))}</span>` +
      (d?.candidate.proposal.feature_name
        ? `<span>${esc(d.candidate.proposal.feature_name)}</span>`
        : "") +
      `</p>`;
    const head = `<div class="trv-hd">${eyebrow}<h2 class="trv-title" tabindex="-1" data-trv-title="">${esc(row.title)}</h2></div>`;
    let inner: string;
    if (d) inner = innerHTML(row, d);
    else if (err) inner = `<div class="trv-in">${calloutHTML({ tone: "danger", body: err })}</div>`;
    else {
      inner = `<div class="trv-in">${loadingHTML("case")}</div>`;
      void loadDetail(row.id);
    }
    box.innerHTML = `<div class="trv-card">${nav}${head}${inner}<div class="trv-foot" data-trv-foot></div></div>`;
    renderFoot();
    if (d) {
      bindHow();
      const { steps } = candidateSteps(row, d, () => textSteps(d), chaptersOf(row.id));
      // The body holds the player and the steps: a step click seeks the video too.
      const body = box.querySelector<HTMLElement>(".trv-body");
      if (body?.querySelector("[data-trv-player]"))
        bindPlayer(body, steps, detailCtl.signal, (i) => paintSteps(row, d, i));
      if (row.suggestion === "add" || row.suggestion === "add_merged") void loadMenus();
    }
  }

  function innerHTML(row: CandidateRow, d: CandidateDetailResponse): string {
    const c = d.candidate;
    const look = BAND[row.suggestion];
    let extra = "";
    if (row.suggestion === "merge" && c.similar) {
      const lib = c.similar.case;
      const href = routeURL({ project: ctx.projectId, view: "case", caseRef: lib.key });
      extra =
        `<div class="trv-cmp"><div class="trv-cmp-box"><b>${esc(t("tests.review.similar.this"))}</b>${statsHTML(c.similar.candidate)}</div>` +
        `<div class="trv-cmp-box"><b><a href="${esc(href)}">${esc(lib.key)}</a><span>${esc(lib.title)}</span></b>${statsHTML(c.similar.library)}</div></div>`;
    }
    const band = bandHTML({
      tone: look.tone,
      icon: look.icon,
      title: look.title(row),
      meta: "",
      metaParts: mainMeta(row),
      titleTag: "h3",
      bodyHTML: `<p>${esc(reasonText(c.reason.code, c.reason.args))}</p>`,
      extraHTML: extra,
    });
    let how = "";
    if (row.suggestion === "add" || row.suggestion === "add_merged")
      how = `<div data-trv-how>${howHTML(row.id, d)}</div>`;
    else if (row.suggestion === "merge" && c.merge_into) {
      const names = c.merge_into.collections.map((x) => x.name);
      const body = names.length
        ? t("tests.review.merge_how.body", { key: c.merge_into.key, cols: listOf(names) })
        : t("tests.review.merge_how.body_none", { key: c.merge_into.key });
      how = `<section class="trv-how"><h4 class="trv-h">${esc(t("tests.review.merge_how.title"))}</h4><p class="trv-how-text">${esc(body)}</p></section>`;
    }
    return `<div class="trv-in">${band}${how}${bodyHTML(row, d)}</div>`;
  }

  function statsHTML(s: RecordingStats): string {
    return metaHTML([
      t("tests.review.similar.steps", { count: s.steps }),
      t("tests.review.similar.checks", { count: s.checks }),
      recordedText(s.recorded_at),
    ]);
  }

  // ---------------------------------------------------------------- how it enters

  function featureLabel(e: Edit, d: CandidateDetailResponse): string {
    if (e.newFeature) return e.newFeature;
    const f = features?.find((x) => x.id === e.featureId);
    if (f) return f.name;
    if (
      e.featureId &&
      e.featureId === d.candidate.proposal.feature_id &&
      d.candidate.proposal.feature_name
    )
      return d.candidate.proposal.feature_name;
    return t("tests.review.how.no_feature");
  }

  function howHTML(id: string, d: CandidateDetailResponse): string {
    const e = editOf(id);
    if (!e) return "";
    const off = !allowed();
    const title = denyTitle();
    const tok = (key: string, label: string, entries: MenuEntry[]) =>
      tokenHTML({
        label,
        disabled: off,
        attrs: {
          "data-trv-tok": key,
          "aria-controls": `trv-menu-${key}`,
          title,
        },
        menuHTML: off
          ? ""
          : menuHTML(entries, {
              id: `trv-menu-${key}`,
              label: HOW_MENU_LABEL[key as HowTok](),
              floating: true,
              align: "start",
              attrs: { "data-trv-menu": key },
            }),
      });
    const featureEntries: MenuEntry[] = [
      ...(features ?? []).map((f) => ({
        title: f.name,
        sub: f.status === "proposed" ? t("tests.review.how.proposed_feature") : undefined,
        role: "menuitemradio" as const,
        checked: !e.newFeature && f.id === e.featureId,
        attrs: { "data-v": f.id },
      })),
      ...(features?.length ? [{ sep: true } as const] : []),
      {
        title: t("tests.review.how.new_feature"),
        keepOpen: true,
        attrs: { "data-v": "", "data-trv-newf": "" },
      },
      {
        slot: "newf",
        html:
          `<div class="trv-newf" hidden><label class="visually-hidden" for="trv-newf-${esc(id)}">${esc(t("tests.review.how.new_feature_label"))}</label>` +
          `<input type="text" id="trv-newf-${esc(id)}" class="trv-newf-input" maxlength="80" value="${esc(e.newFeature)}" placeholder="${esc(t("tests.review.how.new_feature_placeholder"))}" data-trv-newf-input></div>`,
      },
    ];
    const colEntries: MenuEntry[] = cols.length
      ? cols.map((c) => ({
          title: c.name,
          role: "menuitemcheckbox" as const,
          box: true,
          checked: e.collectionIds.includes(c.id),
          keepOpen: true,
          attrs: { "data-v": c.id },
        }))
      : [{ note: t("tests.review.how.no_collections") }];
    const colNames = cols.filter((c) => e.collectionIds.includes(c.id)).map((c) => c.name);
    const where = whereText(envs);
    const prodEntries: MenuEntry[] = [
      {
        title: t("tests.review.how.menu_off_prod"),
        sub: where.offProdSub || undefined,
        role: "menuitemradio",
        checked: !e.prodSafe,
        attrs: { "data-v": "stg" },
      },
      {
        title: t("tests.review.how.menu_with_prod"),
        sub: where.withProdSub || undefined,
        role: "menuitemradio",
        checked: e.prodSafe,
        attrs: { "data-v": "both" },
      },
    ];
    const sentence = howParts(colNames.length > 0);
    const slots: Record<string, string> = {
      feature: tok("feature", featureLabel(e, d), featureEntries),
      cols: tok(
        "cols",
        colNames.length ? listOf(colNames) : t("tests.review.how.no_collection"),
        colEntries,
      ),
      where: tok("where", e.prodSafe ? where.withProd : where.offProd, prodEntries),
    };
    let text = sentence.map((p, i) => (i % 2 ? (slots[p] ?? "") : esc(p))).join("");
    if (allCols.length)
      text +=
        " " +
        esc(
          colNames.length
            ? t("tests.review.how.all_cols_also", { names: listOf(allCols) })
            : t("tests.review.how.all_cols_still", { names: listOf(allCols) }),
        );
    const p = d.candidate.proposal;
    const why = prodReasonText(p.prod_safe, p.prod_safe_reason.code, p.prod_safe_reason.args);
    return (
      `<section class="trv-how"><h4 class="trv-h tp-meta"><span>${esc(t("tests.review.how.title"))}</span>` +
      `<span class="trv-hint">${esc(t("tests.review.how.hint"))}</span></h4>` +
      `<div class="trv-sent">${text}</div>${why ? `<p class="trv-why">${esc(why)}</p>` : ""}</section>`
    );
  }

  function renderHow(reopen?: { tok: string; value: string }): void {
    const box = host.querySelector<HTMLElement>("[data-trv-how]");
    const row = rowById(cur);
    const d = row ? details.get(row.id) : undefined;
    if (!box || !row || !d) return;
    box.innerHTML = howHTML(row.id, d);
    bindHow();
    if (reopen) {
      handles.get(reopen.tok)?.open();
      box
        .querySelector<HTMLElement>(`[data-trv-menu="${reopen.tok}"] [data-v="${reopen.value}"]`)
        ?.focus();
    }
  }

  function bindHow(): void {
    howCtl?.abort();
    howCtl = new AbortController();
    handles.clear();
    const box = host.querySelector<HTMLElement>("[data-trv-how]");
    if (!box) return;
    for (const trigger of box.querySelectorAll<HTMLElement>("[data-trv-tok]")) {
      const key = trigger.getAttribute("data-trv-tok") ?? "";
      const menu = box.querySelector<HTMLElement>(`[data-trv-menu="${key}"]`);
      if (!menu) continue;
      handles.set(
        key,
        bindMenu(menu, trigger, {
          signal: howCtl.signal,
          focus: "checked",
          onSelect: (item) => onHowPick(key as HowTok, item),
        }),
      );
    }
    const input = box.querySelector<HTMLInputElement>("[data-trv-newf-input]");
    input?.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
          ev.stopPropagation();
          return;
        }
        ev.stopPropagation();
        if (ev.key !== "Enter") return;
        ev.preventDefault();
        const name = input.value.trim();
        const e = cur ? editOf(cur) : null;
        if (!name || !e) return;
        e.newFeature = name;
        e.featureId = "";
        handles.get("feature")?.close(true);
        renderHow();
      },
      { signal: howCtl.signal },
    );
  }

  function onHowPick(key: HowTok, item: HTMLElement): void {
    const e = cur ? editOf(cur) : null;
    if (!e) return;
    const v = item.getAttribute("data-v") ?? "";
    if (key === "feature") {
      if (item.hasAttribute("data-trv-newf")) {
        const slot = item.parentElement?.querySelector<HTMLElement>(".trv-newf");
        if (slot) {
          slot.hidden = false;
          slot.querySelector<HTMLInputElement>("input")?.focus();
        }
        return;
      }
      e.featureId = v;
      e.newFeature = "";
      renderHow();
      return;
    }
    if (key === "cols") {
      e.collectionIds = e.collectionIds.includes(v)
        ? e.collectionIds.filter((x) => x !== v)
        : [...e.collectionIds, v];
      renderHow({ tok: "cols", value: v });
      return;
    }
    e.prodSafe = v === "both";
    renderHow();
  }

  // ---------------------------------------------------------------- body

  function failedAt(steps: StepView[]): { step: number; check: number } | undefined {
    for (const s of steps) {
      const i = s.checks.findIndex((c) => c.pass === false);
      if (i >= 0) return { step: s.index, check: i };
    }
    return undefined;
  }

  function textSteps(d: CandidateDetailResponse): StepView[] {
    const lines = (s: string) =>
      s
        .split("\n")
        .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*])\s*/, "").trim())
        .filter(Boolean);
    const steps = lines(d.steps_text?.steps ?? "");
    const expected = lines(d.steps_text?.expected ?? "");
    return steps.map((label, i) => ({
      index: i,
      kind: "",
      label,
      start_ms: null,
      end_ms: null,
      wait_cut_ms: 0,
      shot_artifact_ids: [],
      ran: false,
      error: "",
      checks:
        i === steps.length - 1
          ? expected.map((x) => ({
              label: x,
              expected: x,
              observed: "",
              pass: null,
              measured: false,
              metric: "",
              value: null,
            }))
          : [],
    }));
  }

  function bodyHTML(row: CandidateRow, d: CandidateDetailResponse): string {
    const sel = d.page?.selected ?? null;
    const { steps, noVerdicts, blocked } = candidateSteps(
      row,
      d,
      () => textSteps(d),
      chaptersOf(row.id),
    );
    const checks = steps.reduce((n, s) => n + s.checks.length, 0);
    const failed = failedAt(steps);
    const taskVideo = !blocked && !sel ? (taskVideos.get(row.id)?.video ?? "") : "";
    let player: string;
    if (taskVideo) {
      // Main has not run: the task run the take came from, so the reviewer sees what enters.
      const label = t("tests.review.player.task");
      player = `<div class="trv-player" data-trv-player>${playerHTML({
        videoURL: `${apiBase()}/task-attachments/${encodeURIComponent(taskVideo)}`,
        steps,
        current: step,
        failedSteps: [],
        label,
        title: row.title,
      })}</div><p class="trv-cap">${esc(label)}</p>`;
    } else if (blocked || !sel?.video_id) {
      const why =
        d.candidate.reason.code === "no_recording" && d.candidate.reason.args.why === "blocked"
          ? t("tests.review.novideo.blocked")
          : d.candidate.reason.code === "no_recording" && d.candidate.reason.args.why === "waived"
            ? t("tests.review.novideo.waived")
            : t("tests.review.novideo.none");
      player = `<div class="trv-novid"><b>${esc(t("tests.review.novideo.title"))}</b><span>${esc(why)}</span></div>`;
    } else {
      const base = apiBase();
      const failedRun = sel.run.outcome === "fail" || row.main_result === "fail";
      const label = failedRun
        ? t("tests.review.player.main_failed")
        : t("tests.review.player.main");
      player = `<div class="trv-player" data-trv-player>${playerHTML({
        videoURL: `${base}/evidence/artifacts/${encodeURIComponent(sel.video_id)}`,
        posterURL: sel.poster_id
          ? `${base}/evidence/artifacts/${encodeURIComponent(sel.poster_id)}`
          : undefined,
        steps,
        current: step,
        failedSteps: failed ? [failed.step] : [],
        label,
        title: row.title,
      })}</div><p class="trv-cap">${esc(label)}</p>`;
    }
    const stepsHead =
      `<div class="trv-sh"><b>${esc(t("tests.review.steps.title"))}</b>` +
      metaHTML([
        t("tests.review.steps.count", { count: steps.length }),
        t("tests.review.steps.checks", { count: checks }),
      ]) +
      `</div>`;
    return (
      `<div class="trv-body${blocked ? " trv-body-off" : ""}"><div class="trv-media">${player}</div>` +
      `<div class="trv-steps">${stepsHead}<div data-trv-steps>${stepsHTML(steps, { current: step, failed, showTimes: Boolean(sel) || Boolean(taskVideo), noVerdicts })}</div></div></div>`
    );
  }

  function paintSteps(row: CandidateRow, d: CandidateDetailResponse, i: number): void {
    step = i;
    const box = host.querySelector<HTMLElement>("[data-trv-steps]");
    if (!box) return;
    const { steps, noVerdicts } = candidateSteps(row, d, () => textSteps(d), chaptersOf(row.id));
    box.innerHTML = stepsHTML(steps, {
      current: i,
      failed: failedAt(steps),
      showTimes: Boolean(d.page?.selected) || Boolean(taskVideos.get(row.id)?.video),
      noVerdicts,
    });
  }

  // ---------------------------------------------------------------- foot

  function paintFoot(): void {
    const box = host.querySelector<HTMLElement>("[data-trv-foot]");
    const row = rowById(cur);
    if (!box || !row) return;
    const acts = footActions(row);
    const off = !allowed();
    const title = denyTitle();
    const mine = busy?.id === row.id ? busy.action : null;
    const busyLabel: Record<string, () => string> = {
      approve: () => t("tests.review.act.approving"),
      add_new: () => t("tests.review.act.approving"),
      approve_merged: () => t("tests.review.act.approving"),
      separate: () => t("tests.review.act.approving"),
      merge: () => t("tests.review.act.merging"),
      discard: () => t("tests.review.act.discarding"),
    };
    const buttons = acts
      .map((a) =>
        buttonHTML({
          label: mine === a.action ? busyLabel[a.action]() : a.label,
          variant: a.primary ? "primary" : "default",
          disabled: (a.action !== "record" && off) || !!busy,
          title: a.action !== "record" ? title : undefined,
          attrs: { "data-trv-act": a.action, "data-trv-primary": a.primary ? "" : undefined },
        }),
      )
      .join("");
    const approveWord =
      row.suggestion === "discard" ? t("tests.review.kbd.discard") : t("tests.review.kbd.approve");
    const hint =
      `<p class="trv-kb" aria-hidden="true">` +
      `<span>${kbdHTML("A", { size: "sm" })} ${esc(approveWord)}</span>` +
      `<span>${kbdHTML("D", { size: "sm" })} ${esc(t("tests.review.kbd.discard"))}</span>` +
      `<span>${kbdHTML(["↑", "↓"], { size: "sm" })} ${esc(t("tests.review.kbd.move"))}</span>` +
      `<span>${kbdHTML("X", { size: "sm" })} ${esc(t("tests.review.kbd.pick"))}</span></p>`;
    const err = footError
      ? calloutHTML({ tone: "danger", body: footError, cls: "trv-foot-err" })
      : "";
    box.innerHTML = `${err}${hint}<div class="trv-acts">${buttons}</div>`;
  }

  // ---------------------------------------------------------------- events

  function move(by: number): void {
    const list = flat();
    const at = list.findIndex((r) => r.id === cur);
    const to = at + by;
    if (at < 0 || to < 0 || to >= list.length) return;
    select(list[to].id, { scroll: true });
  }

  function togglePick(id: string): void {
    if (picks.has(id)) picks.delete(id);
    else picks.add(id);
    renderList();
  }

  host.addEventListener(
    "click",
    (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>(
        "[data-trv-open],[data-trv-rec],[data-trv-clear],[data-trv-bulk],[data-trv-act],[data-trv-move],[data-trv-back],[data-trv-undo],[data-trv-retry]",
      );
      if (!el || !host.contains(el) || (el as HTMLButtonElement).disabled) return;
      if (el.hasAttribute("data-trv-open")) return select(el.getAttribute("data-trv-open") ?? "");
      if (el.hasAttribute("data-trv-rec")) {
        picks.clear();
        for (const r of flat()) if (r.recommended) picks.add(r.id);
        renderList();
        return;
      }
      if (el.hasAttribute("data-trv-clear")) {
        picks.clear();
        renderList();
        host.querySelector<HTMLElement>("[data-trv-all]")?.focus();
        return;
      }
      if (el.hasAttribute("data-trv-bulk"))
        return void decideBulk(el.getAttribute("data-trv-bulk") as BulkAction);
      if (el.hasAttribute("data-trv-act"))
        return run(el.getAttribute("data-trv-act") as FootAction["action"]);
      if (el.hasAttribute("data-trv-move")) return move(Number(el.getAttribute("data-trv-move")));
      if (el.hasAttribute("data-trv-back")) {
        routeCandidate = "";
        linkNote = "";
        ctx.go({ tab: "review", params: {} });
        renderAll();
        return;
      }
      if (el.hasAttribute("data-trv-undo")) {
        const id = el.getAttribute("data-trv-undo") ?? "";
        undo([id]).catch((err: unknown) => ctx.toast(errorText(err), "err"));
        return;
      }
      if (el.hasAttribute("data-trv-retry")) {
        phase = "loading";
        renderAll();
        void load();
      }
    },
    { signal: ctx.signal },
  );

  host.addEventListener(
    "change",
    (e) => {
      const el = e.target as HTMLInputElement;
      if (el.hasAttribute("data-trv-pick"))
        return togglePick(el.getAttribute("data-trv-pick") ?? "");
      if (el.hasAttribute("data-trv-all")) {
        const rows = flat();
        const all = rows.length > 0 && rows.every((r) => picks.has(r.id));
        picks.clear();
        if (!all) for (const r of rows) picks.add(r.id);
        renderList();
        host.querySelector<HTMLElement>("[data-trv-all]")?.focus();
      }
    },
    { signal: ctx.signal },
  );

  host.addEventListener(
    "toggle",
    (e) => {
      const el = e.target;
      if (el instanceof HTMLDetailsElement && el.hasAttribute("data-trv-done")) doneOpen = el.open;
    },
    { signal: ctx.signal, capture: true },
  );

  // The undo toast goes above the detail's sticky foot, so the next candidate's actions stay usable.
  document.body.classList.add("trv-has-foot");
  renderAll();
  void load();

  return {
    destroy() {
      detailCtl?.abort();
      howCtl?.abort();
      sizer?.disconnect();
      document.body.classList.remove("trv-has-foot");
    },
    onRoute(r: TestsRoute) {
      const want = r.params.get("candidate") ?? "";
      if (want === routeCandidate) return;
      routeCandidate = want;
      if (want && rowById(want)) {
        cur = want;
        step = 0;
        linkNote = "";
      } else if (phase === "ready") settleRoute();
      renderAll();
    },
    onKey(e: KeyboardEvent) {
      // A proposal menu open means the person is editing how the candidate enters: no decision.
      if (phase !== "ready" || [...handles.values()].some((h) => h.isOpen())) return false;
      const act = keyAction(e);
      if (!act) return false;
      if (act === "next" || act === "prev") {
        move(act === "next" ? 1 : -1);
        return true;
      }
      if (act === "pick") {
        if (!cur) return false;
        togglePick(cur);
        return true;
      }
      const row = rowById(cur);
      if (!row || busy || !allowed()) return false;
      const acts = footActions(row);
      if (act === "approve") {
        const primary = acts.find((a) => a.primary);
        if (!primary || primary.action === "record") return false;
        run(primary.action);
        return true;
      }
      run("discard");
      return true;
    },
    onEscape() {
      if (picks.size) {
        picks.clear();
        renderList();
        return true;
      }
      return false;
    },
    refresh() {
      // The decided list too, so a candidate= decided meanwhile reads as decided in the note.
      void load(true, true);
    },
  };
}

type HowTok = "feature" | "cols" | "where";

const HOW_MENU_LABEL: Record<HowTok, () => string> = {
  feature: () => t("tests.review.how.menu_feature"),
  cols: () => t("tests.review.how.menu_cols"),
  where: () => t("tests.review.how.menu_where"),
};

// The Tests tab of a task: which acceptance criteria the cases prove, what a person must bring so
// the agent can finish (grouped by the kind of need the agent declared, from the daemon's catalog),
// and each case as one line that opens result first: what happened, how it is tested, and one line of
// facts with the "More" menu. Everything here reads the structured
// fields the daemon keeps (criteria, covers, preconditions, needs, tried, writes_data, round); an
// older task without them falls back to what it has: criteria parsed from the brief, a blocked case
// with no needs in the "other" row, the round of a run read from the stage moves.

import { t } from "../i18n";
import { splitBrief } from "./brief";
import { clockLabel, type Chapter } from "./evidence-view";
import { videoFrameHTML } from "./video-viewer";
import { roundAt, type Visit } from "./rounds";
import { fmtDayClock } from "./time";
import {
  priorityLabel,
  runAgoLabel,
  type TestCase,
  type TestCaseRun,
  type TestCaseStatus,
} from "./test-cases";
import type { TaskLibraryLink } from "./tests-api";
import { routeURL } from "./tests/router";
import {
  attrsHTML,
  buttonHTML,
  calloutHTML,
  disclosureHTML,
  emptyStateHTML,
  esc,
  fieldHTML,
  icoSvg,
  mdHTML,
  menuHTML,
  sectionHeadHTML,
  skeletonHTML,
  tagClasses,
  type MenuEntry,
  type MenuItem,
} from "./ui";

export interface TvAttachment {
  id: string;
  filename: string;
  mime_type?: string;
}

// The summary's bar: one segment per status, as wide as its share of the cases. Not run fills the
// rest with the track.
const BAR_GROUPS = ["pass", "fail", "blocked", "queued", "waived"] as const;

export function barSegments(
  cases: ReadonlyArray<Pick<TestCase, "status">>,
): Array<{ group: (typeof BAR_GROUPS)[number]; pct: number }> {
  if (!cases.length) return [];
  return BAR_GROUPS.map((group) => ({
    group,
    pct: (cases.filter((c) => groupOf(c.status) === group).length / cases.length) * 100,
  })).filter((s) => s.pct > 0);
}

function barHTML(cases: readonly TestCase[]): string {
  const segs = barSegments(cases)
    .map((s) => `<i class="tv-bar-${s.group}" style="width:${+s.pct.toFixed(3)}%"></i>`)
    .join("");
  return cases.length ? `<div class="tv-bar" aria-hidden="true">${segs}</div>` : "";
}

// ---------- criteria ----------

export interface CriterionLite {
  key: string;
  text: string;
  approved_at?: string | null;
}

const CRITERION_LINE =
  /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?(?:\*\*|__)?(AC-\d+)(?:\*\*|__|\b)\s*[:.)\-–—]?\s*(?:\*\*|__)?\s*(.*)$/;

// The criteria of a task: the daemon's list, or for a task written before it kept one, the AC-n
// lines of the brief's acceptance-criteria section.
export function criteriaOf(task: {
  criteria?: CriterionLite[] | null;
  body?: string;
}): CriterionLite[] {
  if (task.criteria?.length) return task.criteria;
  const sec = splitBrief(task.body ?? "").sections.find((s) => s.slug === "acceptance-criteria");
  if (!sec) return [];
  const out: CriterionLite[] = [];
  for (const line of sec.source.split("\n")) {
    const m = CRITERION_LINE.exec(line);
    if (m && !out.some((c) => c.key === m[1])) out.push({ key: m[1], text: m[2].trim() });
  }
  return out;
}

export type CriterionState = "ok" | "waived" | "part" | "wait" | "fail" | "untested" | "none";

export function coversOf(c: Pick<TestCase, "covers">): string[] {
  return (c.covers ?? []).filter(Boolean);
}

// How far the cases that cover a criterion prove it: every one passes (ok), passes with some skipped
// by a person (waived), some pass (part), one waits for a person or runs again (wait), one fails
// (fail), none ran yet (untested), no case covers it (none).
export function criterionState(
  key: string,
  cases: ReadonlyArray<Pick<TestCase, "covers" | "status">>,
): CriterionState {
  const cs = cases.filter((c) => coversOf(c).includes(key));
  if (!cs.length) return "none";
  if (cs.some((c) => c.status === "fail")) return "fail";
  const pass = cs.filter((c) => c.status === "pass").length;
  if (pass === cs.length) return "ok";
  if (cs.every((c) => c.status === "pass" || c.status === "waived")) return "waived";
  if (pass) return "part";
  if (cs.some((c) => c.status === "blocked" || c.status === "queued")) return "wait";
  return "untested";
}

export function criterionStateLabel(s: CriterionState): string {
  switch (s) {
    case "ok":
      return t("lib.tests_view.criteria.state.ok");
    case "waived":
      return t("lib.tests_view.criteria.state.waived");
    case "part":
      return t("lib.tests_view.criteria.state.part");
    case "wait":
      return t("lib.tests_view.criteria.state.wait");
    case "fail":
      return t("lib.tests_view.criteria.state.fail");
    case "untested":
      return t("lib.tests_view.criteria.state.untested");
    case "none":
      return t("lib.tests_view.criteria.state.none");
  }
}

// ---------- needs ----------

export type NeedAction = "access" | "by_hand" | "skip" | "rerun" | "review_video";

export interface NeedKindEntry {
  kind: string;
  icon?: string;
  order: number;
  actions: string[];
  secrets: boolean;
  title?: string;
  help?: string;
}

// The sprite has no glyph for some catalog icons; these stand in.
const ICON_FALLBACK: Partial<Record<string, string>> = {
  smartphone: "monitor",
  globe: "link",
  key: "lock",
};
const SPRITE = new Set([
  "monitor",
  "link",
  "lock",
  "server",
  "eye",
  "help",
  "user",
  "alert",
  "flag",
  "clock",
  "settings",
]);

export function needIcon(icon: string | undefined): string {
  const name = ICON_FALLBACK[icon ?? ""] ?? icon ?? "";
  return SPRITE.has(name) ? name : "help";
}

// A kind the catalog does not list (an older daemon, a catalog that did not load) still gets a
// row: it offers testing by hand and skipping, like "other".
function unknownKind(kind: string): NeedKindEntry {
  return { kind, icon: "help", order: 1000, actions: ["by_hand", "skip"], secrets: false };
}

export function needTitle(k: NeedKindEntry): string {
  const title = (k.title ?? "").trim();
  return title || t("lib.tests_view.needs.untitled");
}

export function newestRuns(c: Pick<TestCase, "runs">): TestCaseRun[] {
  return [...(c.runs ?? [])].sort((a, b) =>
    a.ran_at < b.ran_at ? 1 : a.ran_at > b.ran_at ? -1 : 0,
  );
}

// The run that says why the case waits for a person: its newest blocked run.
export function blockingRun(c: Pick<TestCase, "runs">): TestCaseRun | undefined {
  return newestRuns(c).find((r) => r.verdict === "blocked");
}

export interface NeedGroup {
  kind: NeedKindEntry;
  cases: TestCase[];
  labels: string[];
  secrets: Array<{ name: string; label: string }>;
  tried: number;
  triedResult: string;
  writesData: number;
}

// The blocked cases grouped by what a person has to bring. A case with several needs falls in the
// hardest one to get (lowest catalog order); one without needs (an older agent) falls in "other".
export function needGroups(
  cases: readonly TestCase[],
  catalog: readonly NeedKindEntry[],
): NeedGroup[] {
  const byKind = new Map(catalog.map((k) => [k.kind, k]));
  const kindOf = (k: string) => byKind.get(k) ?? unknownKind(k);
  const groups = new Map<string, NeedGroup>();
  for (const c of cases) {
    if (c.status !== "blocked") continue;
    const run = blockingRun(c);
    const needs = run?.needs ?? [];
    const main = needs.length
      ? needs.map((n) => kindOf(n.kind)).sort((a, b) => a.order - b.order)[0]
      : kindOf("other");
    const g = groups.get(main.kind) ?? {
      kind: main,
      cases: [],
      labels: [],
      secrets: [],
      tried: 0,
      triedResult: "",
      writesData: 0,
    };
    g.cases.push(c);
    for (const n of needs) {
      const label = n.label.trim();
      if (label && !g.labels.includes(label)) g.labels.push(label);
      for (const s of n.secrets ?? []) {
        if (s.name && !g.secrets.some((x) => x.name === s.name))
          g.secrets.push({ name: s.name, label: s.label || s.name });
      }
    }
    if (run?.tried === "simulated" || run?.tried === "partial") {
      g.tried++;
      if (!g.triedResult && run.tried_result) g.triedResult = run.tried_result;
    }
    if (run?.writes_data) g.writesData++;
    groups.set(main.kind, g);
  }
  return [...groups.values()].sort((a, b) => a.kind.order - b.kind.order);
}

export function groupActions(k: NeedKindEntry): NeedAction[] {
  const known: NeedAction[] = ["access", "by_hand", "skip", "rerun", "review_video"];
  return k.actions.filter((a): a is NeedAction => (known as string[]).includes(a));
}

// The actions that start the column again: "Re-run" and "Give access" (the server stores the access
// and relaunches the column in one step, and refuses both where no agent would run).
const RELAUNCHING: readonly string[] = ["access", "rerun"];

// Whether an action can be offered: one that re-runs the column needs a column with an agent.
export function actionOffered(a: string, canRerun: boolean): boolean {
  return canRerun || !RELAUNCHING.includes(a);
}

// ---------- rounds ----------

export function runRound(
  r: Pick<TestCaseRun, "round" | "ran_at">,
  visits: readonly Visit[],
): number {
  return r.round && r.round > 0 ? r.round : roundAt(visits, r.ran_at);
}

export interface RoundCell {
  last: TestCaseRun["verdict"];
  all: Array<TestCaseRun["verdict"]>;
}

export function caseRounds(
  c: Pick<TestCase, "runs">,
  visits: readonly Visit[],
): Map<number, RoundCell> {
  const out = new Map<number, RoundCell>();
  const oldest = newestRuns(c).reverse();
  for (const r of oldest) {
    const n = runRound(r, visits);
    const cell = out.get(n) ?? { last: r.verdict, all: [] };
    cell.last = r.verdict;
    cell.all.push(r.verdict);
    out.set(n, cell);
  }
  return out;
}

// ---------- groups of the list ----------

export type CaseGroup = "blocked" | "queued" | "fail" | "pass" | "waived" | "untested";
// What breaks first, then what waits for a person, then what is on its way; what passed goes last.
export const CASE_GROUPS: readonly CaseGroup[] = [
  "fail",
  "blocked",
  "queued",
  "untested",
  "waived",
  "pass",
];

export function groupOf(s: TestCaseStatus): CaseGroup {
  return s === "blocked" || s === "queued" || s === "fail" || s === "pass" || s === "waived"
    ? s
    : "untested";
}

// The word for a case's status in this tab, the same set its groups and result blocks use (Passed,
// Failed, Skipped…), for the row icons, round squares, tooltips and the status select of "Change
// the result by hand".
export function caseStatusWord(s: TestCaseStatus): string {
  switch (s) {
    case "pass":
      return t("lib.tests_view.status.pass");
    case "fail":
      return t("lib.tests_view.status.fail");
    case "blocked":
      return t("lib.tests_view.status.blocked");
    case "queued":
      return t("lib.tests_view.status.queued");
    case "waived":
      return t("lib.tests_view.status.waived");
    case "skipped":
      return t("lib.tests_view.status.skipped");
    case "pending":
      return t("lib.tests_view.status.pending");
  }
}

export function groupLabel(g: CaseGroup): string {
  switch (g) {
    case "blocked":
      return t("lib.tests_view.groups.blocked");
    case "queued":
      return t("lib.tests_view.groups.queued");
    case "fail":
      return t("lib.tests_view.groups.fail");
    case "pass":
      return t("lib.tests_view.groups.pass");
    case "waived":
      return t("lib.tests_view.groups.waived");
    case "untested":
      return t("lib.tests_view.groups.untested");
  }
}

export function groupCases<C extends Pick<TestCase, "status">>(
  cases: readonly C[],
): Array<{ group: CaseGroup; cases: C[] }> {
  return CASE_GROUPS.map((group) => ({
    group,
    cases: cases.filter((c) => groupOf(c.status) === group),
  })).filter((g) => g.cases.length);
}

export function stepsOf(c: Pick<TestCase, "steps">): string[] {
  return c.steps
    .split("\n")
    .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*+])\s*/, "").trim())
    .filter(Boolean);
}

// The person who skipped a waived case and why: its newest waived run.
export function waiver(c: Pick<TestCase, "runs">): TestCaseRun | undefined {
  return newestRuns(c).find((r) => r.verdict === "waived");
}

// ---------- forms ----------

export type HandVerdict = "pass" | "fail" | "waived";

export function verdictNeedsNote(v: HandVerdict, note: string): boolean {
  return v !== "pass" && !note.trim();
}

// The daemon keeps observed to one short sentence (280 characters) and the detail in note.
export const OBSERVED_MAX = 280;

// What a person's note becomes in a run: observed alone when it fits, else its first sentence (cut to
// OBSERVED_MAX) as observed and the whole text as note, the way thulu-browser records a long one.
export function personRunFields(text: string): { observed: string; note?: string } {
  const all = text.trim();
  const chars = [...all];
  if (chars.length <= OBSERVED_MAX) return { observed: all };
  const first = /^.+?[.!?](?=\s)/su.exec(all)?.[0] ?? "";
  const head = first && [...first].length <= OBSERVED_MAX ? first : "";
  return { observed: head || `${chars.slice(0, OBSERVED_MAX - 1).join("")}…`, note: all };
}

export interface HandState {
  kind: string;
  title: string;
  icon: string;
  keys: string[];
  at: number;
  ticks: Partial<Record<string, number[]>>;
  results: Partial<Record<string, { v: HandVerdict; note: string }>>;
  // Walking the cases again after every one has a result: the runner shows the case at `at`, with
  // its result, instead of the summary.
  reviewing?: boolean;
}

// The summary shows once every case has a result, unless the person went back to review one.
export function handSummary(h: Pick<HandState, "keys" | "results" | "reviewing">): boolean {
  return handDone(h) && !h.reviewing;
}

export function handDone(h: Pick<HandState, "keys" | "results">): boolean {
  return h.keys.length > 0 && h.keys.every((k) => h.results[k]);
}

export function handTally(h: Pick<HandState, "keys" | "results">): Record<HandVerdict, number> {
  const out = { pass: 0, fail: 0, waived: 0 };
  for (const k of h.keys) {
    const r = h.results[k];
    if (r) out[r.v]++;
  }
  return out;
}

export interface AccessDraft {
  secrets: Record<string, string>;
  environment: string;
}

export type AccessProblem = "secret" | "environment" | null;

// Every secret the agent named needs a value, and with secrets an environment to keep them in.
export function accessProblem(
  names: readonly string[],
  d: AccessDraft,
): { problem: AccessProblem; name?: string } {
  const missing = names.find((n) => !(d.secrets[n] ?? "").trim());
  if (missing) return { problem: "secret", name: missing };
  if (names.length && !d.environment) return { problem: "environment" };
  return { problem: null };
}

export function secretIsHidden(name: string): boolean {
  return /PASS|SECRET|TOKEN|KEY|CODE|PIN/i.test(name);
}

// ---------- HTML ----------

export interface EnvChoice {
  id: string;
  label: string;
  allowed: boolean;
}

export interface TestsViewInput {
  cases: TestCase[];
  criteria: CriterionLite[];
  catalog: NeedKindEntry[];
  visits: readonly Visit[];
  attachments: TvAttachment[];
  environments: EnvChoice[];
  // The environments are still loading: the access form waits instead of saying there is none.
  environmentsLoading?: boolean;
  // The thread of the agent's stop, for "See the stop in Comments"; empty when there is none.
  stopThread: string;
  md: (src: string) => string;
  attachmentURL: (id: string) => string;
  // inSentence: the name goes inside a sentence ("by you"), not at the start of a line.
  authorName: (author: string, inSentence?: boolean) => string;
  // The agent that wrote the brief's acceptance criteria section; empty when unknown.
  criteriaBy?: string;
  // The status select and the covered box of "Change the result by hand" (writers only).
  manualHTML: (c: TestCase) => string;
  // One run in full (the old run card: verdict, author, links, note, evidence, report).
  runHTML: (r: TestCaseRun) => string;
  // The thumbnails of a run's captures and, when withVideo, its video.
  capturesHTML: (r: TestCaseRun, withVideo: boolean) => string;
  // The task, and the project its library links go to (its first project; empty when it has none).
  taskId: string;
  projectId: string;
  // Each test case's link to the library, by test case id; null while unknown (not loaded, or the
  // fetch failed): rows then carry no tag and nothing is proposed.
  links: Record<string, TaskLibraryLink> | null;
  // The checks a run's take measured: loading, ready, or null when the run has no take to read.
  checks: (r: TestCaseRun) => ChecksState;
}

export type ChecksState = { state: "loading" } | { state: "ready"; checks: TakeCheck[] } | null;

export interface TestsViewState {
  open: ReadonlySet<string>;
  criterion: string;
  criteriaOpen: boolean;
  // The need form open: "access:<kind>" or "skip:<kind>"; empty when none.
  form: string;
  readOnly: boolean;
  // Every passed case shows, not only the first three.
  passAll: boolean;
  // "How it's tested" opened or closed by the person, by case key; a case not in it follows the rule.
  how: ReadonlyMap<string, boolean>;
  // Cases with "Change the result by hand" open, and with their runs and technical detail open.
  manual: ReadonlySet<string>;
  tech: ReadonlySet<string>;
  hand: HandState | null;
  stageLabel: string;
  canSendBack: boolean;
  // The task's column has an agent to run again: false on the first and the last columns and on a
  // column nobody staffs, where "Re-run" and "Give access" (which re-runs it) would start nothing.
  canRerun: boolean;
  // Add / import / run with an agent, and the notices that go with them.
  toolsHTML: string;
  notesHTML: string;
}

const GROUP_ICON: Record<CaseGroup, string> = {
  pass: "check",
  fail: "x",
  blocked: "user",
  queued: "play",
  waived: "arrow-right",
  untested: "",
};

function stIconHTML(s: string): string {
  const g = groupOf(s as TestCaseStatus);
  const label = caseStatusWord(s as TestCaseStatus);
  const icon = GROUP_ICON[g];
  return `<span class="tv-st tv-st-${g}" role="img" aria-label="${esc(label)}" title="${esc(label)}">${icon ? icoSvg(icon) : ""}</span>`;
}

function keyChipHTML(c: Pick<TestCase, "key" | "title" | "status">, withStatus = false): string {
  return `<button type="button" class="tv-key-chip" data-tv-open="${esc(c.key)}" title="${esc(c.title)}">${withStatus ? stIconHTML(c.status) : ""}<span>${esc(c.key)}</span></button>`;
}

// Whether re-running the task's column starts an agent: only a working column (not the first, the
// last or a virtual one) with an agent assigned to the task or to the column's template.
export function stageReruns(
  stage: { id: string; initial?: boolean; terminal?: boolean; virtual?: boolean } | undefined,
  assigned: Readonly<Record<string, string>> | null | undefined,
  staffed: ReadonlySet<string>,
): boolean {
  if (!stage || stage.initial || stage.terminal || stage.virtual) return false;
  return !!assigned?.[stage.id] || staffed.has(stage.id);
}

function linkButtonHTML(label: string, attrs: Record<string, string | boolean>): string {
  return buttonHTML({ label, variant: "link", cls: "tv-link", attrs });
}

function acNumber(key: string): string {
  return key.replace(/^AC-/, "");
}

function newestRunOf(cases: readonly TestCase[]): TestCaseRun | undefined {
  return cases
    .flatMap((c) => c.runs ?? [])
    .sort((a, b) => (a.ran_at < b.ran_at ? 1 : a.ran_at > b.ran_at ? -1 : 0))
    .at(0);
}

export function testsSummaryHTML(input: TestsViewInput, state: TestsViewState): string {
  const cases = input.cases;
  const pass = cases.filter((c) => c.status === "pass").length;
  const acs = input.criteria.map((a) => ({ ...a, state: criterionState(a.key, cases) }));
  const proven = acs.filter((a) => a.state === "ok").length;
  const last = newestRunOf(cases);
  const top = `<div class="tv-sum-top">
      <span class="tv-big">${esc(t("lib.tests_view.summary.pass", { pass, total: cases.length }))}</span>
      ${acs.length ? `<span class="tv-muted">${esc(t("lib.tests_view.summary.proven", { proven, total: acs.length }))}</span>` : ""}
      ${last ? `<span class="tv-faint tv-sum-by">${esc(t("lib.tests_view.summary.last_run", { when: fmtDayClock(last.ran_at), who: input.authorName(last.author, true) }))}</span>` : ""}
    </div>`;
  if (!acs.length) return `<div class="tv-sum">${top}${barHTML(cases)}</div>`;
  const covering = (key: string) => cases.filter((c) => coversOf(c).includes(key));
  const squares = acs
    .map((a) => {
      const tip = [
        `${a.key} · ${criterionStateLabel(a.state)}`,
        a.text,
        covering(a.key)
          .map((c) => `${c.key}: ${caseStatusWord(c.status)}`)
          .join(" · "),
      ]
        .filter(Boolean)
        .join("\n");
      return `<button${attrsHTML({
        type: "button",
        class: `tv-ac tv-ac-${a.state}`,
        "aria-pressed": state.criterion === a.key ? "true" : "false",
        "data-tv-ac": a.key,
        title: tip,
        "aria-label": t("lib.tests_view.criteria.filter", {
          key: a.key,
          state: criterionStateLabel(a.state),
        }),
      })}>${esc(acNumber(a.key))}</button>`;
    })
    .join("");
  const rows = acs
    .map((a) => {
      const cs = covering(a.key);
      return `<div class="tv-ac-row"><span class="tv-ac tv-ac-${a.state}" title="${esc(`${a.key} · ${criterionStateLabel(a.state)}`)}">${esc(acNumber(a.key))}</span><span class="tv-ac-t">${esc(a.text)}</span><span class="tv-ac-cases">${
        cs.length
          ? cs.map((c) => keyChipHTML(c, true)).join("")
          : `<span class="tv-faint">${esc(criterionStateLabel("none"))}</span>`
      }</span></div>`;
    })
    .join("");
  const key = [
    ["ok", t("lib.tests_view.criteria.key.ok")],
    ["part", t("lib.tests_view.criteria.key.part")],
    ["wait", t("lib.tests_view.criteria.key.wait")],
  ]
    .map(([s, label]) => `<span class="tv-ac-k tv-ac-k-${s}"></span>${esc(label)}`)
    .join("");
  return `<div class="tv-sum">
      ${top}
      ${barHTML(cases)}
      <div class="tv-acs-row">
        <span class="tv-acs-label" id="tv-acs-label">${esc(t("lib.tests_view.criteria.title"))}</span>
        <div class="tv-acs" role="group" aria-labelledby="tv-acs-label">${squares}</div>
        <span class="tv-acs-key" aria-hidden="true">${key}</span>
      </div>
      ${disclosureHTML({
        variant: "code",
        cls: "tv-ac-list",
        open: state.criteriaOpen,
        attrs: { "data-tv-criteria": true },
        summaryHTML: `${esc(t("lib.tests_view.criteria.read"))}${
          input.criteriaBy
            ? ` <span class="tv-faint">${esc(t("lib.tests_view.criteria.written_by", { who: input.criteriaBy }))}</span>`
            : ""
        }`,
        bodyHTML: `<div class="tv-ac-rows">${rows}</div>`,
      })}
    </div>`;
}

function actionButtonHTML(
  a: NeedAction,
  g: NeedGroup,
  primary: boolean,
  state: TestsViewState,
): string {
  const kind = g.kind.kind;
  const variant = primary ? "primary" : "ghost";
  const open = (form: string) => (state.form === form ? "true" : "false");
  switch (a) {
    case "access":
      return buttonHTML({
        label: t("lib.tests_view.result.give_access"),
        icon: "lock",
        size: "sm",
        variant,
        attrs: { "data-tv-form": `access:${kind}`, "aria-expanded": open(`access:${kind}`) },
      });
    case "by_hand":
      return buttonHTML({
        label: t("lib.tests_view.result.by_hand"),
        icon: "play",
        size: "sm",
        variant,
        attrs: { "data-tv-hand": kind },
      });
    case "review_video":
      return buttonHTML({
        label: t("lib.tests_view.needs.review_video"),
        icon: "eye",
        size: "sm",
        variant,
        attrs: { "data-tv-open": g.cases[0]?.key ?? "" },
      });
    case "rerun":
      return buttonHTML({
        label: t("lib.tests_view.needs.fixed_rerun"),
        icon: "refresh",
        size: "sm",
        variant,
        attrs: { "data-tv-action": "rerun" },
      });
    case "skip":
      return buttonHTML({
        label: t("lib.tests_view.result.skip"),
        icon: "arrow-right",
        size: "sm",
        variant: "ghost",
        attrs: { "data-tv-form": `skip:${kind}`, "aria-expanded": open(`skip:${kind}`) },
      });
  }
}

function formFootHTML(cancelForm: string, submit: string, disabled = false): string {
  return `<p class="form-error tv-form-error" data-tv-error role="alert" hidden></p>
      <div class="tv-form-foot">
        ${buttonHTML({ label: t("common.buttons.cancel"), size: "sm", attrs: { "data-tv-form": cancelForm } })}
        ${buttonHTML({ label: submit, size: "sm", variant: "primary", type: "submit", disabled })}
      </div>`;
}

export function accessFormHTML(
  g: NeedGroup,
  input: Pick<TestsViewInput, "environments" | "environmentsLoading">,
): string {
  const keys = g.cases.map((c) => c.key).join(", ");
  const kind = g.kind.kind;
  const fields = g.secrets
    .map((s, i) => {
      const id = `tv-secret-${kind}-${i}`;
      return fieldHTML({
        label: s.label,
        for: id,
        errorId: `${id}-error`,
        hintHTML: `<code>${esc(s.name)}</code>`,
        control: `<input${attrsHTML({
          id,
          type: secretIsHidden(s.name) ? "password" : "text",
          "data-tv-secret": s.name,
          autocomplete: "off",
          spellcheck: "false",
          required: true,
        })}>`,
      });
    })
    .join("");
  const usable = input.environments.filter((e) => e.allowed);
  const loading = !usable.length && !!input.environmentsLoading;
  const envField = !g.secrets.length
    ? ""
    : loading
      ? `<p class="tv-faint" role="status">${esc(t("lib.tests_view.access.environments_loading"))}</p>`
      : usable.length
        ? fieldHTML({
            label: t("lib.tests_view.access.environment"),
            for: `tv-env-${kind}`,
            help: t("lib.tests_view.access.environment_help"),
            control: `<select${attrsHTML({ id: `tv-env-${kind}`, "data-tv-env": true })}>${usable
              .map((e) => `<option value="${esc(e.id)}">${esc(e.label)}</option>`)
              .join("")}</select>`,
          })
        : calloutHTML({
            tone: "warn",
            icon: "warn",
            body: t("lib.tests_view.access.no_environment"),
          });
  const lead = g.secrets.length
    ? t("lib.tests_view.access.lead_secrets", { cases: keys })
    : t("lib.tests_view.access.lead", { cases: keys });
  return `<form class="tv-form" data-tv-access="${esc(kind)}" novalidate>
      <p class="tv-nform-h">${esc(lead)}</p>
      ${fields ? `<div class="tv-secret-grid">${fields}</div>` : ""}
      ${envField}
      ${fieldHTML({
        label: t("lib.tests_view.access.reason"),
        for: `tv-access-why-${kind}`,
        optional: true,
        control: `<textarea${attrsHTML({ id: `tv-access-why-${kind}`, name: "reason", rows: "2" })}></textarea>`,
      })}
      ${g.writesData ? `<p class="tv-faint">${esc(t("lib.tests_view.access.writes_data"))}</p>` : ""}
      ${formFootHTML(`access:${kind}`, t("lib.tests_view.access.submit", { count: g.cases.length }), g.secrets.length > 0 && !usable.length)}
    </form>`;
}

export function skipFormHTML(g: NeedGroup): string {
  const keys = g.cases.map((c) => c.key).join(", ");
  const kind = g.kind.kind;
  return `<form class="tv-form" data-tv-skip="${esc(kind)}" novalidate>
      ${fieldHTML({
        label: t("lib.tests_view.skip.reason", { cases: keys }),
        for: `tv-skip-why-${kind}`,
        errorId: `tv-skip-why-${kind}-error`,
        help: t("lib.tests_view.skip.help"),
        control: `<textarea${attrsHTML({ id: `tv-skip-why-${kind}`, name: "reason", rows: "3", required: true })}></textarea>`,
      })}
      ${formFootHTML(`skip:${kind}`, t("lib.tests_view.skip.submit", { count: g.cases.length }))}
    </form>`;
}

function needFactsHTML(g: NeedGroup): string {
  const tried = g.tried
    ? `<span class="tv-nf tv-nf-ok">${icoSvg("check")}${esc(
        g.triedResult
          ? t("lib.tests_view.result.tried", { result: g.triedResult })
          : t("lib.tests_view.needs.tried", { count: g.tried }),
      )}</span>`
    : "";
  const writes = g.writesData
    ? `<span class="tv-nf tv-nf-warn">${icoSvg("alert")}${esc(
        g.writesData === g.cases.length
          ? t("lib.tests_view.needs.writes_all")
          : t("lib.tests_view.needs.writes_some", { count: g.writesData }),
      )}</span>`
    : "";
  return tried || writes ? `<div class="tv-need-facts">${tried}${writes}</div>` : "";
}

function needRowHTML(g: NeedGroup, input: TestsViewInput, state: TestsViewState): string {
  const acts = groupActions(g.kind).filter((a) => actionOffered(a, state.canRerun));
  const primary = acts.find((a) => a !== "skip");
  const kind = g.kind.kind;
  const labels = g.labels.length
    ? `<p class="tv-need-labels">${esc(g.labels.join(" · "))}</p>`
    : "";
  const buttons = state.readOnly
    ? ""
    : `<div class="tv-need-l2"><div class="tv-need-acts">${acts.map((a) => actionButtonHTML(a, g, a === primary, state)).join("")}</div></div>`;
  let form = "";
  if (!state.readOnly && state.form === `access:${kind}` && acts.includes("access")) {
    form = accessFormHTML(g, input);
  } else if (!state.readOnly && state.form === `skip:${kind}`) form = skipFormHTML(g);
  return `<div class="tv-need-row" data-kind="${esc(kind)}">
      <span class="tv-need-ic">${icoSvg(needIcon(g.kind.icon))}</span>
      <div class="tv-need-l1"><b>${esc(needTitle(g.kind))}</b><span class="tv-need-cases">${g.cases.map((c) => keyChipHTML(c)).join("")}</span></div>
      ${labels}
      ${needFactsHTML(g)}
      ${buttons}
      ${form}
    </div>`;
}

export function needsBlockHTML(input: TestsViewInput, state: TestsViewState): string {
  if (state.hand) return handRunnerHTML(state.hand, input);
  const groups = needGroups(input.cases, input.catalog);
  const queued = input.cases.filter((c) => c.status === "queued").length;
  if (!groups.length) {
    if (!queued) return "";
    return `<div class="tv-needs-quiet" id="tv-needs" role="status">${icoSvg("play")}<span>${esc(
      t("lib.tests_view.needs.running_again", { count: queued }),
    )}</span></div>`;
  }
  const blocked = groups.reduce((n, g) => n + g.cases.length, 0);
  const sub = queued
    ? t("lib.tests_view.needs.sub_queued", { count: blocked, queued })
    : t("lib.tests_view.needs.sub", { count: blocked });
  const links = state.readOnly
    ? []
    : [
        state.canSendBack
          ? linkButtonHTML(t("lib.tests_view.needs.send_back"), { "data-tv-action": "send_back" })
          : "",
        state.canRerun
          ? linkButtonHTML(t("lib.tests_view.needs.rerun", { stage: state.stageLabel }), {
              "data-tv-action": "rerun",
            })
          : "",
      ];
  if (input.stopThread) {
    links.push(
      linkButtonHTML(t("lib.tests_view.needs.see_stop"), { "data-tv-stop": input.stopThread }),
    );
  }
  const shown = links.filter(Boolean);
  const alt = shown.length
    ? `<p class="tv-alt">${esc(t("lib.tests_view.needs.code_wrong"))} ${shown.join(`<span class="tv-faint" aria-hidden="true">·</span>`)}</p>`
    : "";
  return `<section class="tv-needs" id="tv-needs" aria-labelledby="tv-needs-h">
      ${sectionHeadHTML({ title: t("lib.tests_view.needs.title"), id: "tv-needs-h", level: 4, asideHTML: `<span class="tv-sec-r">${esc(sub)}</span>` })}
      <div class="tv-need-rows">${groups.map((g) => needRowHTML(g, input, state)).join("")}</div>
      ${alt}
    </section>`;
}

function passIfHTML(c: TestCase, input: Pick<TestsViewInput, "md">): string {
  if (!c.expected.trim()) return "";
  return `<div class="tv-passif"><h5 class="tv-h">${icoSvg("check", { size: "sm" })}${esc(t("lib.tests_view.detail.pass_if"))}</h5>${mdHTML(input.md(c.expected), { compact: true })}</div>`;
}

function verdictBarHTML(
  key: string,
  note: string,
  mode: "hand" | "case",
  chosen?: HandVerdict,
): string {
  // In the runner the result already given stays pressed, so walking back shows it.
  const btn = (v: HandVerdict, icon: string, label: string) =>
    buttonHTML({
      label,
      icon,
      size: "sm",
      variant: "default",
      attrs: {
        "data-tv-verdict": v,
        "data-key": key,
        "data-mode": mode,
        ...(mode === "hand" ? { "aria-pressed": String(v === chosen) } : {}),
      },
    });
  return `<div class="tv-verdicts">
      ${btn("pass", "check", t("lib.tests_view.verdict.pass"))}
      ${btn("fail", "x", t("lib.tests_view.verdict.fail"))}
      ${btn("waived", "arrow-right", t("lib.tests_view.verdict.skip"))}
      <input${attrsHTML({
        type: "text",
        class: "tv-note",
        value: note,
        "data-tv-note": key,
        "data-mode": mode,
        placeholder: t("lib.tests_view.verdict.note"),
        "aria-label": t("lib.tests_view.verdict.note_label", { key }),
      })}>
      <p class="form-error tv-form-error" data-tv-note-error="${esc(key)}" role="alert" hidden></p>
    </div>`;
}

// Where focus goes when the hand runner opens: the case's first step to tick, else its note, else
// the panel itself.
export function handFocusTarget(root: ParentNode): HTMLElement | null {
  const panel = root.querySelector<HTMLElement>(".tv-hand");
  if (!panel) return null;
  return (
    panel.querySelector<HTMLElement>("[data-tv-tick]") ??
    panel.querySelector<HTMLElement>("[data-tv-note]") ??
    panel
  );
}

export function handRunnerHTML(h: HandState, input: Pick<TestsViewInput, "cases" | "md">): string {
  const byKey = new Map(input.cases.map((c) => [c.key, c]));
  const done = handSummary(h);
  const dots = h.keys
    .map((k, i) => {
      const r = h.results[k];
      const cls = ["tv-hdot", r && `tv-hdot-${r.v}`, i === h.at && !done && "tv-hdot-cur"]
        .filter(Boolean)
        .join(" ");
      return `<button type="button" class="${cls}" data-tv-hgo="${i}" aria-label="${esc(r ? `${k} · ${caseStatusWord(r.v)}` : k)}">${esc(k)}</button>`;
    })
    .join("");
  const head = `<div class="tv-hand-h"><span class="tv-need-ic">${icoSvg(needIcon(h.icon))}</span><b>${esc(t("lib.tests_view.hand.title"))}</b><span class="tv-muted">${esc(h.title)}</span><div class="tv-hdots">${dots}</div>${buttonHTML({ iconOnly: true, icon: "x", label: t("lib.tests_view.hand.close"), size: "sm", variant: "ghost", attrs: { "data-tv-hand-close": true } })}</div>`;
  const wrap = (body: string, cls = "tv-hand-body") =>
    `<section class="tv-hand" id="tv-needs" tabindex="-1" aria-label="${esc(t("lib.tests_view.hand.title"))}">${head}<div class="${cls}">${body}</div></section>`;
  if (done) {
    const n = handTally(h);
    const parts = [
      n.pass ? t("lib.tests_view.hand.n_pass", { count: n.pass }) : "",
      n.fail ? t("lib.tests_view.hand.n_fail", { count: n.fail }) : "",
      n.waived ? t("lib.tests_view.hand.n_skipped", { count: n.waived }) : "",
    ].filter(Boolean);
    return wrap(
      `<p>${esc(t("lib.tests_view.hand.done", { tally: parts.join(", ") }))}</p>
        <p class="form-error tv-form-error" data-tv-error role="alert" hidden></p>
        <div class="tv-hand-done-row">
          ${buttonHTML({ label: t("lib.tests_view.hand.save"), size: "sm", variant: "primary", attrs: { "data-tv-hand-save": true } })}
          ${buttonHTML({ label: t("lib.tests_view.hand.review"), size: "sm", attrs: { "data-tv-hgo": "0" } })}
        </div>`,
      "tv-hand-done",
    );
  }
  const c = byKey.get(h.keys[h.at]);
  if (!c) return "";
  const ticks = new Set(h.ticks[c.key] ?? []);
  const steps = stepsOf(c);
  const mine = h.results[c.key];
  const run = blockingRun(c);
  const checks = steps.length
    ? `<ol class="tv-checks">${steps
        .map((s, i) => {
          const on = ticks.has(i);
          return `<li><button type="button" class="tv-check${on ? " tv-check-on" : ""}" data-tv-tick="${i}" aria-pressed="${on}"><span class="tv-box">${on ? icoSvg("check", { size: "sm" }) : ""}</span><span>${esc(s)}</span></button></li>`;
        })
        .join("")}</ol>`
    : c.description
      ? mdHTML(input.md(c.description), { compact: true })
      : "";
  return wrap(`<div class="tv-hand-title"><span class="tv-key">${esc(c.key)}</span> ${esc(c.title)} <span class="tv-faint">· ${esc(t("lib.tests_view.hand.case_n", { n: h.at + 1, total: h.keys.length }))}</span></div>
      ${c.preconditions ? `<p class="tv-pre">${esc(c.preconditions)}</p>` : ""}
      <div class="tv-hand-grid">${checks}${passIfHTML(c, input)}</div>
      ${run?.tried_result ? `<p class="tv-hand-tried">${esc(t("lib.tests_view.result.tried", { result: run.tried_result }))}</p>` : ""}
      ${verdictBarHTML(c.key, mine?.note ?? "", "hand", mine?.v)}
      <div class="tv-hand-nav">
        ${buttonHTML({ label: t("lib.tests_view.hand.previous"), variant: "link", disabled: h.at === 0, attrs: { "data-tv-hgo": String(h.at - 1) } })}
        ${handDone(h) ? buttonHTML({ label: t("lib.tests_view.hand.summary"), variant: "link", attrs: { "data-tv-hand-summary": true } }) : ""}
        ${buttonHTML({ label: t("lib.tests_view.hand.next"), variant: "link", disabled: h.at >= h.keys.length - 1, attrs: { "data-tv-hgo": String(h.at + 1) } })}
      </div>`);
}

// ---------- the library link of a case ----------

export type OriginKind = "library" | "proposed" | "expired" | "discarded";

// Where a case of this task stands with the library: in it (its EV key), proposed and waiting for a
// person, a proposal that expired, or one a person discarded. No link, no tag.
export function originOf(
  link: TaskLibraryLink | undefined,
): { kind: OriginKind; key: string } | null {
  if (!link) return null;
  if (link.library_case) return { kind: "library", key: link.library_case.key };
  switch (link.candidate_state) {
    case "pending":
      return { kind: "proposed", key: "" };
    case "expired":
      return { kind: "expired", key: "" };
    case "discarded":
      return { kind: "discarded", key: "" };
    case "":
    case "approved":
    case "merged":
      return null;
  }
}

const ORIGIN_LABEL: Record<OriginKind, () => string> = {
  library: () => t("lib.tests_view.origin.library"),
  proposed: () => t("lib.tests_view.origin.proposed"),
  expired: () => t("lib.tests_view.origin.expired"),
  discarded: () => t("lib.tests_view.origin.discarded"),
};

function originTagHTML(o: { kind: OriginKind; key: string }): string {
  const key = o.key ? `<span class="tag-label tv-orig-key">${esc(o.key)}</span>` : "";
  return `<span class="${tagClasses({ size: "sm", cls: `tv-orig tv-orig-${o.kind}` })}"><span class="tag-label">${esc(ORIGIN_LABEL[o.kind]())}</span>${key}</span>`;
}

// ---------- checks of a run ----------

export interface TakeCheck {
  label: string;
  expected: string;
  observed: string;
  // Seconds into the run's video; null when no chapter matches.
  at: number | null;
}

interface TakeStep {
  kind?: string;
  case?: string;
  label?: string;
  url?: string;
  target?: string;
  key?: string;
  text?: string;
  expected?: string;
  observed?: string;
}

// Steps that never get a chapter of their own to point a check at.
const NOT_ACTIONS = new Set(["verify", "note", "beat", "hold", "shot", "viewport", "a11y"]);

// What a step's chapter title carries: its label, else the URL it opens or the name it acts on
// (thulu-browser writes "Open {url}", "Click "{name}"" when a step has no label).
function stepHint(s: TakeStep): string {
  if (s.label?.trim()) return s.label.trim();
  if (s.url?.trim()) return s.url.trim();
  const target = s.target ?? "";
  const m = /name="((?:[^"\\]|\\.)*)"/.exec(target) ?? /^text="((?:[^"\\]|\\.)*)"$/.exec(target);
  if (m) return m[1];
  return (s.key ?? s.text ?? "").trim();
}

// How a take names the case a verify step checks: by its key ("TC-1", "EV-3", "F3") when one take
// films several cases, else by a sentence.
const CASE_KEY = /^[A-Za-z]{1,8}-?\d+$/;

function isCaseKey(s: string): boolean {
  return CASE_KEY.test(s);
}

// The checks a take measured for one case, each with the minute of the video where it happens.
// A take that films several cases names each verify step's case by key: only the steps of caseKey
// count, and when none is its own the case has no measured checks. A take of one case names its
// checks by sentence and every verify step counts. A check reads as the step's label (the sentence
// thulu-browser shows as its chapter), else the sentence its case is named by; repeated steps with
// the same sentence fold into one. The minute is the first chapter, from where the last check
// landed, whose title names the check, else the chapter of the action right before it.
export function takeChecks(take: unknown, chapters: readonly Chapter[], caseKey = ""): TakeCheck[] {
  const root = take as { steps?: unknown; take?: { steps?: unknown } } | null;
  const raw = Array.isArray(root?.steps) ? root.steps : root?.take?.steps;
  const steps: Array<TakeStep | null> = Array.isArray(raw) ? (raw as Array<TakeStep | null>) : [];
  const titles = chapters.map((c) => c.title.toLowerCase());
  const find = (needle: string, from: number): number => {
    const n = needle.toLowerCase();
    if (!n) return -1;
    for (let i = from; i < titles.length; i++) if (titles[i].includes(n)) return i;
    return from > 0 ? find(needle, 0) : -1;
  };
  const caseOf = (s: TakeStep | null) => (typeof s?.case === "string" ? s.case.trim() : "");
  const verifies = steps.filter((s) => s?.kind === "verify");
  const key = caseKey.trim().toLowerCase();
  const mine = (s: TakeStep | null) => !!key && caseOf(s).toLowerCase() === key;
  const keyed = verifies.some((s) => isCaseKey(caseOf(s)));
  const counts = verifies.some(mine)
    ? mine
    : keyed
      ? () => false
      : (s: TakeStep | null) => !!caseOf(s) || !!s?.label?.trim();
  const out: TakeCheck[] = [];
  let cursor = 0;
  steps.forEach((s, i) => {
    if (s?.kind !== "verify" || !counts(s)) return;
    const named = caseOf(s);
    const label = firstText(s.label, isCaseKey(named) ? "" : named);
    if (!label) return;
    let at = find(label, cursor);
    if (at < 0) {
      for (let j = i - 1; j >= 0; j--) {
        const prev = steps[j];
        if (!prev || NOT_ACTIONS.has(prev.kind ?? "")) continue;
        at = find(stepHint(prev), cursor);
        break;
      }
    }
    if (at >= 0) cursor = at;
    const sec = at >= 0 ? chapters[at].start : null;
    const same = out.find((c) => c.label === label);
    if (same) {
      same.expected ||= (s.expected ?? "").trim();
      same.observed ||= (s.observed ?? "").trim();
      same.at ??= sec;
      return;
    }
    out.push({
      label,
      expected: (s.expected ?? "").trim(),
      observed: (s.observed ?? "").trim(),
      at: sec,
    });
  });
  return out;
}

// ---------- a case opened ----------

const ROW_GLYPH: Record<CaseGroup, string> = {
  pass: "check",
  fail: "x",
  blocked: "",
  queued: "play",
  waived: "arrow-right",
  untested: "",
};

// The row's status circle: filled in the status colour with a light glyph; blocked is "!".
function rowIconHTML(s: TestCaseStatus): string {
  const g = groupOf(s);
  const label = caseStatusWord(s);
  const glyph = ROW_GLYPH[g] ? icoSvg(ROW_GLYPH[g]) : g === "blocked" ? "!" : "";
  return `<span class="tv-st tv-st-solid tv-st-${g}" role="img" aria-label="${esc(label)}" title="${esc(label)}">${glyph}</span>`;
}

function isPlayable(a: TvAttachment | undefined): a is TvAttachment {
  return !!a && (/^video\//.test(a.mime_type ?? "") || /\.(mp4|webm|mov)$/i.test(a.filename));
}

// The run's video as a frame that opens the large viewer; its VTT track gives the viewer the steps.
function videoHTML(c: TestCase, r: TestCaseRun, input: TestsViewInput): string {
  const v = input.attachments.find((a) => a.id === r.video_attachment_id);
  if (!r.video_attachment_id || !isPlayable(v)) return "";
  const vtt =
    r.vtt_attachment_id && input.attachments.some((a) => a.id === r.vtt_attachment_id)
      ? `<track kind="subtitles" default src="${esc(input.attachmentURL(r.vtt_attachment_id))}" label="${esc(t("lib.tests_view.detail.subtitles"))}">`
      : "";
  return videoFrameHTML({
    src: input.attachmentURL(v.id),
    title: [c.key, c.title.trim()].filter(Boolean).join(" · "),
    video: { class: "tv-video", "aria-label": t("lib.tests_view.result.video") },
    tracksHTML: vtt,
  });
}

// The first of these texts that says something, trimmed.
function firstText(...texts: Array<string | undefined>): string {
  return texts.map((x) => x?.trim() ?? "").find(Boolean) ?? "";
}

// The newest run whose verdict is the case's status: the run the result block speaks for.
export function resultRun(c: Pick<TestCase, "runs" | "status">): TestCaseRun | undefined {
  return newestRuns(c).find((r) => r.verdict === c.status);
}

// The run whose recording the result block shows: the newest run with the case's verdict that has
// a video, a take or captures still attached. A person who confirms a failure by hand records a run
// with no recording, and the agent's video of the same failure stays in view. Without any, the
// result run.
export function evidenceRun(
  c: Pick<TestCase, "runs" | "status">,
  has: (attachmentId: string) => boolean = () => true,
): TestCaseRun | undefined {
  const same = newestRuns(c).filter((r) => r.verdict === c.status);
  const kept = (id: string | undefined) => !!id && has(id);
  return (
    same.find(
      (r) =>
        kept(r.video_attachment_id) ||
        kept(r.take_attachment_id) ||
        r.capture_attachment_ids.some(kept),
    ) ?? same[0]
  );
}

// A piece of text as a check would quote it: no surrounding quotes, closing punctuation or case.
function quotedForm(s: string): string {
  return s
    .trim()
    .replace(/^["'“”‘’«»]+|["'“”‘’«».!?]+$/gu, "")
    .trim()
    .toLowerCase();
}

// What an agent recorded as observed, when it reads as a sentence. Raw text (a URL, key=value
// pairs, a hash, or the values of several checks joined by semicolons) stays in the runs' technical
// detail. checks are the take's checks, when they have loaded.
export function readableObserved(
  text: string | undefined,
  checks: readonly TakeCheck[] = [],
): string {
  const s = text?.trim() ?? "";
  if (!s) return "";
  if (/\bhttps?:\/\/|\bwww\.|[?&][\w-]+=/i.test(s)) return "";
  if (/\b[\w.-]+=\S/.test(s)) return "";
  if (/\b[0-9a-f]{12,}\b/i.test(s)) return "";
  if ((s.match(/;/g) ?? []).length >= 2) return "";
  // A semicolon after a full stop, or before a capital, joins two checks' values ("Name is
  // required.; Surname is required.", "Email is required; Enter a valid email."): a list, not a
  // sentence, which would go on in lower case.
  if (/[.!?]\s*;|;\s*\p{Lu}/u.test(s)) return "";
  // Every piece is a value one of the checks below already quotes.
  if (s.includes(";") && checks.length) {
    const quoted = checks.map((k) => `${k.label}\n${k.observed}`.toLowerCase());
    const parts = s.split(";").map(quotedForm);
    if (parts.every((p) => p && quoted.some((q) => q.includes(p)))) return "";
  }
  return s;
}

function byHTML(r: TestCaseRun, input: TestsViewInput): string {
  const parts = [
    r.author ? input.authorName(r.author) : "",
    t("lib.tests_view.result.round", { n: runRound(r, input.visits) }),
    runAgoLabel(r.ran_at),
  ].filter(Boolean);
  return `<small class="tv-res-by">${parts.map((p) => `<span>${esc(p)}</span>`).join("")}</small>`;
}

function checksHTML(c: TestCase, r: TestCaseRun | undefined, input: TestsViewInput, seek: boolean) {
  const head = `<h5 class="tv-res-h">${esc(t("lib.tests_view.result.checks"))}</h5>`;
  const st = r ? input.checks(r) : null;
  if (st?.state === "loading") {
    return `<div class="tv-chk-col" aria-busy="true">${head}${skeletonHTML({ lines: 3, cls: "tv-chk-skel" })}</div>`;
  }
  const measured = st?.state === "ready" ? st.checks : [];
  const list: TakeCheck[] = measured.length
    ? measured
    : c.expected.trim()
      ? [{ label: c.expected.trim(), expected: "", observed: "", at: null }]
      : [];
  if (!list.length) return "";
  // A pass vouches for every check; a failed task run keeps no per-check verdict, so the checks go
  // unmarked and Expected / Saw above carry the failure.
  const ok = r?.verdict === "pass" || (!r && c.status === "pass");
  const items = list
    .map((k) => {
      const mark = `<span class="tv-chk-m" aria-hidden="true">${ok ? icoSvg("check") : ""}</span>`;
      const clock = k.at !== null ? clockLabel(k.at) : "";
      const at =
        clock && seek
          ? `<button type="button" class="tv-chk-at" data-tv-seek="${k.at}" title="${esc(t("lib.tests_view.result.seek"))}" aria-label="${esc(t("lib.tests_view.result.seek_to", { at: clock, check: k.label }))}">${esc(clock)}</button>`
          : "";
      return `<li>${mark}<span>${esc(k.label)}</span>${at}</li>`;
    })
    .join("");
  return `<div class="tv-chk-col">${head}<ul class="tv-chk">${items}</ul></div>`;
}

// The video (or the captures, when there is no video) beside the checks.
function evidenceRowHTML(c: TestCase, r: TestCaseRun | undefined, input: TestsViewInput): string {
  const video = r ? videoHTML(c, r, input) : "";
  const media = video || (r?.capture_attachment_ids.length ? input.capturesHTML(r, true) : "");
  const checks = checksHTML(c, r, input, !!video);
  if (!media && !checks) return "";
  return `<div class="tv-evg">${media ? `<div class="tv-evg-media">${media}</div>` : ""}${checks}</div>`;
}

function resultBlockHTML(tone: "ok" | "danger" | "warn", title: string, sub: string, body: string) {
  return `<div class="tv-res tv-res-${tone}"><h4 class="tv-res-t">${esc(title)}${sub}</h4>${body}</div>`;
}

// The blocked case's need kind: the hardest one its newest blocked run named, as the needs block
// groups it.
function needKindOf(c: TestCase, catalog: readonly NeedKindEntry[]): NeedKindEntry {
  return needGroups([{ ...c, status: "blocked" }], catalog)[0]?.kind ?? unknownKind("other");
}

const BLOCKED_ACTIONS = ["access", "by_hand", "skip"] as const;

function blockedResultHTML(c: TestCase, input: TestsViewInput, state: TestsViewState): string {
  const run = blockingRun(c);
  const kind = needKindOf(c, input.catalog);
  const labels = (run?.needs ?? []).map((n) => n.label.trim()).filter(Boolean);
  let tried = "";
  if (run?.tried_result?.trim()) {
    tried = t("lib.tests_view.result.tried", { result: run.tried_result.trim() });
  } else if (run?.tried === "simulated") {
    tried = t("lib.tests_view.detail.tried_simulated");
  } else if (run?.tried === "partial") {
    tried = t("lib.tests_view.detail.tried_partial");
  }
  const offered = BLOCKED_ACTIONS.filter(
    (a) => kind.actions.includes(a) && actionOffered(a, state.canRerun),
  );
  const button = (a: (typeof BLOCKED_ACTIONS)[number], primary: boolean) => {
    const variant = primary ? "primary" : "default";
    switch (a) {
      case "access":
        return buttonHTML({
          label: t("lib.tests_view.result.give_access"),
          size: "sm",
          variant,
          attrs: { "data-tv-goform": `access:${kind.kind}` },
        });
      case "by_hand":
        return buttonHTML({
          label: t("lib.tests_view.result.by_hand"),
          size: "sm",
          variant,
          attrs: { "data-tv-hand": kind.kind },
        });
      case "skip":
        return buttonHTML({
          label: t("lib.tests_view.result.skip"),
          size: "sm",
          variant: "default",
          attrs: { "data-tv-goform": `skip:${kind.kind}` },
        });
    }
  };
  const acts =
    state.readOnly || !offered.length
      ? ""
      : `<div class="tv-res-acts">${offered.map((a, i) => button(a, i === 0 && a !== "skip")).join("")}</div>`;
  const body = [
    labels.length ? `<p class="tv-res-p">${esc(labels.join(" "))}</p>` : "",
    tried ? `<p class="tv-res-p tv-res-quiet">${esc(tried)}</p>` : "",
    run?.writes_data
      ? `<p class="tv-res-p tv-res-quiet">${esc(t("lib.tests_view.detail.writes_data"))}</p>`
      : "",
    acts,
  ].join("");
  return resultBlockHTML(
    "warn",
    t("lib.tests_view.result.blocked"),
    `<small class="tv-res-by"><span>${esc(needTitle(kind))}</span></small>`,
    body,
  );
}

// The result first, with one message per status.
export function resultHTML(c: TestCase, input: TestsViewInput, state: TestsViewState): string {
  const g = groupOf(c.status);
  if (g === "pass" || g === "fail") {
    const r = resultRun(c);
    const by = r ? byHTML(r, input) : "";
    const has = (id: string) => input.attachments.some((a) => a.id === id);
    if (g === "pass") {
      const ev = evidenceRun(c, has);
      const st = ev ? input.checks(ev) : null;
      const said = readableObserved(r?.observed, st?.state === "ready" ? st.checks : []);
      const saw = said ? `<p class="tv-res-p">${esc(said)}</p>` : "";
      return resultBlockHTML(
        "ok",
        t("lib.tests_view.result.pass"),
        by,
        saw + evidenceRowHTML(c, ev, input),
      );
    }
    const exp = c.expected.trim();
    const saw = firstText(r?.observed, r?.note);
    const cmp =
      exp || saw
        ? `<div class="tv-cmp"><div><b>${esc(t("lib.tests_view.result.expected"))}</b>${esc(exp || "—")}</div><div><b>${esc(t("lib.tests_view.result.saw"))}</b>${esc(saw || "—")}</div></div>`
        : "";
    return resultBlockHTML(
      "danger",
      t("lib.tests_view.result.fail"),
      by,
      cmp + evidenceRowHTML(c, evidenceRun(c, has), input),
    );
  }
  if (g === "blocked") return blockedResultHTML(c, input, state);
  if (g === "waived") {
    const w = waiver(c);
    return calloutHTML({
      tone: "info",
      icon: "arrow-right",
      cls: "tv-res-waived",
      title: t("lib.tests_view.detail.skipped_by", {
        who: w ? input.authorName(w.author, true) : t("lib.tests_view.result.someone"),
      }),
      body: firstText(w?.note) || t("lib.tests_view.detail.no_reason"),
      actionsHTML: state.readOnly
        ? ""
        : buttonHTML({
            label: t("lib.tests_view.result.retest"),
            size: "sm",
            attrs: { "data-tv-retest": c.key },
          }),
    });
  }
  const text =
    g === "queued" ? t("lib.tests_view.result.queued") : t("lib.tests_view.result.not_tested");
  return `<p class="tv-res-none">${esc(text)}</p>`;
}

// "How it's tested" starts open only when the case waits for a person: blocked, or the hand runner
// is walking it.
export function howStartsOpen(
  c: Pick<TestCase, "key" | "status">,
  state: Pick<TestsViewState, "hand">,
): boolean {
  return c.status === "blocked" || !!state.hand?.keys.includes(c.key);
}

function howHTML(c: TestCase, input: TestsViewInput, state: TestsViewState): string {
  const steps = stepsOf(c);
  const open = state.how.get(c.key) ?? howStartsOpen(c, state);
  const pre = c.preconditions?.trim()
    ? `<p class="tv-how-pre"><b>${esc(t("lib.tests_view.how.before"))}</b> ${esc(c.preconditions.trim())}</p>`
    : "";
  const desc =
    c.description.trim() && !pre
      ? mdHTML(input.md(c.description), { compact: true, cls: "tv-how-desc" })
      : "";
  const list = steps.length
    ? `<ol class="tv-how-steps">${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>`
    : "";
  const passIf = c.expected.trim()
    ? `<div class="tv-how-passif"><b>${esc(t("lib.tests_view.detail.pass_if"))}</b>${mdHTML(input.md(c.expected), { compact: true })}</div>`
    : "";
  const body =
    pre || desc || list || passIf
      ? pre + desc + list + passIf
      : `<p class="tv-muted">${esc(t("lib.tests_view.detail.no_steps"))}</p>`;
  const count = steps.length
    ? `<span class="tv-how-n">${esc(t("lib.tests_view.how.steps", { count: steps.length }))}</span>`
    : "";
  return `<div class="tv-how">${disclosureHTML({
    variant: "row",
    open,
    attrs: { "data-tv-how": c.key },
    summaryHTML: `<span class="tv-how-s"><span class="tv-how-t">${esc(t("lib.tests_view.how.title"))}</span>${count}</span>`,
    bodyHTML: `<div class="tv-how-in">${body}</div>`,
  })}</div>`;
}

const PRIORITY_META: Record<TestCase["priority"], () => string> = {
  low: () => t("lib.tests_view.meta.priority.low"),
  medium: () => t("lib.tests_view.meta.priority.medium"),
  high: () => t("lib.tests_view.meta.priority.high"),
  critical: () => t("lib.tests_view.meta.priority.critical"),
};

// One square per round the case ran in, the colour of its last result there.
function roundsHTML(c: TestCase, input: TestsViewInput): string {
  const cells = [...caseRounds(c, input.visits)].sort((a, b) => a[0] - b[0]);
  if (!cells.length) return "";
  const words = cells.map(([n, cell]) =>
    t("lib.tests_view.meta.round", { n, verdict: caseStatusWord(cell.last) }),
  );
  const squares = cells
    .map(([, cell], i) => `<i class="tv-rd tv-rd-${cell.last}" title="${esc(words[i])}"></i>`)
    .join("");
  return `<span class="tv-rds"><span>${esc(t("lib.tests_view.meta.rounds"))}</span><span class="tv-rds-sq" role="img" aria-label="${esc(words.join(", "))}">${squares}</span></span>`;
}

// The "More" menu of a case. Write items are left out for a reader; with nothing left there is no
// menu.
export function moreEntries(
  c: TestCase,
  index: number,
  input: Pick<TestsViewInput, "cases" | "links" | "projectId" | "taskId">,
  state: Pick<TestsViewState, "readOnly">,
): MenuEntry[] {
  const link = input.links?.[c.id];
  const write = !state.readOnly;
  const item = (title: string, act: string, extra: Partial<MenuItem> = {}): MenuItem => ({
    title,
    ...extra,
    attrs: { "data-tv-menu": act, "data-key": c.key },
  });
  const out: MenuEntry[] = [];
  if (write) {
    out.push(item(t("lib.tests_view.more.manual"), "manual"));
    out.push(item(t("lib.tests_view.more.edit"), "edit"));
  }
  if (write && input.projectId && input.links && !link) {
    out.push({
      title: t("lib.tests_view.more.propose"),
      href: routeURL({
        project: input.projectId,
        view: "new",
        params: { from_task: input.taskId, from_tc: c.id },
      }),
    });
  }
  if (link?.library_case && input.projectId) {
    out.push({
      title: t("lib.tests_view.more.open_library"),
      href: routeURL({ project: input.projectId, view: "case", caseRef: link.library_case.key }),
    });
  }
  const runs = (c.runs ?? []).length;
  if (runs) out.push(item(t("lib.tests_view.more.runs", { count: runs }), "tech"));
  if (write) {
    if (out.length) out.push({ sep: true });
    out.push(item(t("lib.tests_view.more.up"), "up", { disabled: index <= 0 }));
    out.push(
      item(t("lib.tests_view.more.down"), "down", { disabled: index >= input.cases.length - 1 }),
    );
    out.push(item(t("lib.tests_view.more.delete"), "delete", { danger: true }));
  }
  return out;
}

function moreHTML(c: TestCase, index: number, input: TestsViewInput, state: TestsViewState) {
  const entries = moreEntries(c, index, input, state);
  if (!entries.length) return "";
  const id = `tv-more-${c.key}`;
  return `<span class="tv-more">${buttonHTML({
    label: t("lib.tests_view.more.button"),
    size: "sm",
    attrs: {
      "data-tv-more": c.key,
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      "aria-controls": id,
      "aria-label": t("lib.tests_view.more.label", { key: c.key }),
    },
  })}${menuHTML(entries, { floating: true, id, label: t("lib.tests_view.more.label", { key: c.key }) })}</span>`;
}

function metaHTML(c: TestCase, index: number, input: TestsViewInput, state: TestsViewState) {
  const o = originOf(input.links?.[c.id]);
  const covers = coversOf(c);
  const parts = [
    o
      ? `<span class="tv-meta-orig">${esc(ORIGIN_LABEL[o.kind]())}${o.key ? ` <span class="tv-key">${esc(o.key)}</span>` : ""}</span>`
      : "",
    `<span>${esc(covers.length ? t("lib.tests_view.meta.covers", { keys: covers.join(", ") }) : t("lib.tests_view.meta.covers_none"))}</span>`,
    `<span>${esc(Object.hasOwn(PRIORITY_META, c.priority) ? PRIORITY_META[c.priority]() : priorityLabel(c.priority))}</span>`,
    roundsHTML(c, input),
  ].filter(Boolean);
  return `<div class="tv-meta">${parts.join("")}${moreHTML(c, index, input, state)}</div>`;
}

// What the case showed before the redesign, behind "See the runs and the technical detail": the
// agent's raw text, the full note, the history by round and every run in full.
function techHTML(c: TestCase, input: TestsViewInput): string {
  const runs = newestRuns(c);
  const last = runs.at(0);
  if (!last) return "";
  // An agent's run reads "What the agent saw"; a person's verdict by hand, or one sent with an API
  // key, reads neutral.
  const sawTitle = last.author.startsWith("agent:")
    ? t("lib.tests_view.detail.saw")
    : t("lib.tests_view.detail.seen");
  const saw = `<h5 class="tv-h">${esc(sawTitle)}</h5><p class="tv-saw">${esc(last.observed || last.note || t("lib.tests_view.detail.no_observed"))}</p>${
    last.observed && last.note
      ? disclosureHTML({
          variant: "code",
          cls: "tv-full-note",
          summary: t("lib.tests_view.detail.full_note"),
          bodyHTML: mdHTML(input.md(last.note), { compact: true }),
        })
      : ""
  }`;
  const history = `<h5 class="tv-h tv-h-gap">${esc(t("lib.tests_view.detail.history"))}</h5>
       <ol class="tv-tl">${[...runs]
         .reverse()
         .map((r) => {
           const tip = `${caseStatusWord(r.verdict)} · ${input.authorName(r.author)}${r.observed ? `\n${r.observed}` : ""}`;
           return `<li class="tv-tl-i" title="${esc(tip)}">${stIconHTML(r.verdict)}<small>${esc(t("lib.tests_view.list.round_short", { n: runRound(r, input.visits) }))}</small></li>`;
         })
         .join(`<li class="tv-tl-l" aria-hidden="true"></li>`)}</ol>`;
  return disclosureHTML({
    variant: "code",
    cls: "tv-tech",
    open: true,
    attrs: { "data-tv-tech": c.key },
    summary: t("lib.tests_view.more.runs", { count: runs.length }),
    bodyHTML: `<div class="tv-tech-in">${saw}${history}<div class="tv-runs">${runs.map((r) => input.runHTML(r)).join("")}</div></div>`,
  });
}

function manualPanelHTML(c: TestCase, input: TestsViewInput): string {
  return `<div class="tv-manual"><h5 class="tv-h">${esc(t("lib.tests_view.more.manual"))}</h5>${verdictBarHTML(c.key, "", "case")}${input.manualHTML(c)}</div>`;
}

export function caseDetailHTML(
  c: TestCase,
  index: number,
  input: TestsViewInput,
  state: TestsViewState,
): string {
  const manual = !state.readOnly && state.manual.has(c.key) ? manualPanelHTML(c, input) : "";
  const tech = state.tech.has(c.key) ? techHTML(c, input) : "";
  return `<div class="tv-detail" id="tv-detail-${esc(c.key)}">
      ${resultHTML(c, input, state)}
      ${howHTML(c, input, state)}
      ${metaHTML(c, index, input, state)}
      ${manual}
      ${tech}
      <div class="tc-edit-slot"></div>
    </div>`;
}

function caseRowHTML(c: TestCase, index: number, input: TestsViewInput, state: TestsViewState) {
  const open = state.open.has(c.key);
  const o = originOf(input.links?.[c.id]);
  return `<div class="tc-case tv-case${open ? " tv-case-open" : ""}" id="tc-${esc(c.key)}" data-key="${esc(c.key)}">
      <div class="tv-row" role="button" tabindex="0" data-tv-toggle="${esc(c.key)}" aria-expanded="${open}" aria-controls="tv-detail-${esc(c.key)}">
        ${rowIconHTML(c.status)}<span class="tv-key">${esc(c.key)}</span>
        <span class="tv-title">${esc(c.title)}</span>
        <span class="tv-orig-slot">${o ? originTagHTML(o) : ""}</span>
        <span class="tv-chev">${icoSvg("chevron-right")}</span>
      </div>
      ${open ? caseDetailHTML(c, index, input, state) : ""}
    </div>`;
}

// Passed cases past this many fold behind "+ N more cases that passed".
export const PASS_SHOWN = 3;

export function caseListHTML(input: TestsViewInput, state: TestsViewState): string {
  const all = input.cases;
  const filter = state.criterion
    ? input.criteria.find((a) => a.key === state.criterion)
    : undefined;
  const shown = filter ? all.filter((c) => coversOf(c).includes(filter.key)) : all;
  const groups = groupCases(shown)
    .map((g) => {
      let rows = g.cases;
      let more = "";
      const rest = g.group === "pass" ? rows.slice(PASS_SHOWN) : [];
      if (rest.length && !state.passAll && !rest.some((c) => state.open.has(c.key))) {
        rows = rows.slice(0, PASS_SHOWN);
        more = `<button type="button" class="tv-more-pass" data-tv-pass-all>${esc(
          t("lib.tests_view.list.more_passed", {
            count: rest.length,
            keys: rest.map((c) => c.key).join(", "),
          }),
        )}</button>`;
      }
      const inLibrary =
        g.group === "pass" && input.links
          ? g.cases.filter((c) => input.links?.[c.id]?.library_case).length
          : 0;
      const sub = [
        `<span>${esc(String(g.cases.length))}</span>`,
        inLibrary
          ? `<span>${esc(t("lib.tests_view.list.in_library", { count: inLibrary }))}</span>`
          : "",
      ].join("");
      return `<h5 class="tv-grp"><span class="tv-grp-t">${esc(groupLabel(g.group))}</span><span class="tv-grp-n">${sub}</span></h5>${rows
        .map((c) => caseRowHTML(c, all.indexOf(c), input, state))
        .join("")}${more}`;
    })
    .join("");
  const aside = filter
    ? `<span class="tv-sec-r tv-filter" role="status">${esc(t("lib.tests_view.list.covering", { key: filter.key }))} · ${linkButtonHTML(t("lib.tests_view.list.show_all"), { "data-tv-ac": filter.key })}</span>`
    : "";
  const filterText = filter
    ? `<p class="tv-ac-text"><b>${esc(filter.key)}</b> ${esc(filter.text)}</p>`
    : "";
  const body = all.length
    ? `<div class="tv-list">${groups}</div>`
    : emptyStateHTML({ size: "inline", dashed: true, body: t("lib.tests_view.list.empty") });
  return `<section class="tv-cases" aria-labelledby="tv-cases-h">
      ${sectionHeadHTML({ title: t("lib.tests_view.list.heading"), id: "tv-cases-h", level: 4, count: all.length || undefined, asideHTML: aside, actionsHTML: state.toolsHTML })}
      ${state.notesHTML}
      <div class="tc-add-slot"></div>
      ${filterText}
      ${body}
    </section>`;
}

// The whole tab: summary, what a person must bring, and the list.
export function testsViewHTML(input: TestsViewInput, state: TestsViewState): string {
  const summary = input.cases.length ? testsSummaryHTML(input, state) : "";
  return `${summary}${needsBlockHTML(input, state)}${caseListHTML(input, state)}`;
}

// The tab's count: the cases that wait for a person, else every case.
export function testsTabCount(cases: ReadonlyArray<Pick<TestCase, "status">>): {
  n: number;
  warn: boolean;
} {
  const blocked = cases.filter((c) => c.status === "blocked").length;
  return blocked ? { n: blocked, warn: true } : { n: cases.length, warn: false };
}

// The tab's accessible name, with what its count means.
export function testsTabName(c: { n: number; warn: boolean }): string {
  if (!c.n) return t("lib.tests_view.tab.plain");
  return c.warn
    ? t("lib.tests_view.tab.blocked", { count: c.n })
    : t("lib.tests_view.tab.cases", { count: c.n });
}

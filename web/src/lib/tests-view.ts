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
  buttonHTML,
  calloutHTML,
  checkGroupHTML,
  checkResultsHTML,
  disclosureHTML,
  emptyStateHTML,
  esc,
  factsHTML,
  fieldHTML,
  formErrorHTML,
  glyphHTML,
  groupHeadHTML,
  inputHTML,
  listRowHTML,
  listRowsHTML,
  logHTML,
  mdHTML,
  menuHTML,
  metaLineHTML,
  noteHTML,
  outcomeMarkHTML,
  outcomeStripHTML,
  panelHTML,
  progressBarHTML,
  rowGroupBoxedHTML,
  sectionHeadHTML,
  selectHTML,
  skeletonHTML,
  tagHTML,
  textareaHTML,
  type MenuEntry,
  type MenuItem,
  type ProgressTone,
  type ResultTone,
  type TagTone,
} from "./ui";

export interface TvAttachment {
  id: string;
  filename: string;
  mime_type?: string;
}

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

const BAR_TONE: Record<(typeof BAR_GROUPS)[number], ProgressTone> = {
  pass: "ok",
  fail: "danger",
  blocked: "warn",
  queued: "accent",
  waived: "muted",
};

function barHTML(cases: readonly TestCase[]): string {
  if (!cases.length) return "";
  const count = (g: string) => cases.filter((c) => groupOf(c.status) === g).length;
  return progressBarHTML(
    BAR_GROUPS.map((g) => ({
      value: count(g),
      tone: BAR_TONE[g],
      label: `${groupLabel(g)}: ${count(g)}`,
    })),
    { total: cases.length, decorative: true },
  );
}

export interface CriterionLite {
  key: string;
  text: string;
  approved_at?: string | null;
}

const CRITERION_LINE =
  /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?(?:\*\*|__)?(AC-\d+)(?:\*\*|__|\b)\s*[:.)\-–—]?\s*(?:\*\*|__)?\s*(.*)$/;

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

const RELAUNCHING: readonly string[] = ["access", "rerun"];

export function actionOffered(a: string, canRerun: boolean): boolean {
  return canRerun || !RELAUNCHING.includes(a);
}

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

export type CaseGroup = "blocked" | "queued" | "fail" | "pass" | "waived" | "untested";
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

export function waiver(c: Pick<TestCase, "runs">): TestCaseRun | undefined {
  return newestRuns(c).find((r) => r.verdict === "waived");
}

export type HandVerdict = "pass" | "fail" | "waived";

export function verdictNeedsNote(v: HandVerdict, note: string): boolean {
  return v !== "pass" && !note.trim();
}

export const OBSERVED_MAX = 280;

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
  reviewing?: boolean;
}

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
  environmentsLoading?: boolean;
  stopThread: string;
  md: (src: string) => string;
  attachmentURL: (id: string) => string;
  authorName: (author: string, inSentence?: boolean) => string;
  criteriaBy?: string;
  manualHTML: (c: TestCase) => string;
  runHTML: (r: TestCaseRun) => string;
  capturesHTML: (r: TestCaseRun, withVideo: boolean) => string;
  taskId: string;
  projectId: string;
  links: Record<string, TaskLibraryLink> | null;
  checks: (r: TestCaseRun) => ChecksState;
}

export type ChecksState = { state: "loading" } | { state: "ready"; checks: TakeCheck[] } | null;

export interface TestsViewState {
  open: ReadonlySet<string>;
  criterion: string;
  criteriaOpen: boolean;
  form: string;
  readOnly: boolean;
  passAll: boolean;
  how: ReadonlyMap<string, boolean>;
  manual: ReadonlySet<string>;
  tech: ReadonlySet<string>;
  hand: HandState | null;
  stageLabel: string;
  canSendBack: boolean;
  canRerun: boolean;
  toolsHTML: string;
  notesHTML: string;
}

interface OutcomeLook {
  tone: ResultTone;
  tag: TagTone;
  icon?: string;
  glyph?: string;
}

const GROUP_LOOK: Record<CaseGroup, OutcomeLook> = {
  pass: { tone: "ok", tag: "ok", icon: "check" },
  fail: { tone: "danger", tag: "danger", icon: "x" },
  blocked: { tone: "warn", tag: "warn", glyph: "!" },
  queued: { tone: "accent", tag: "neutral", icon: "play" },
  waived: { tone: "muted", tag: "muted", icon: "arrow-right" },
  untested: { tone: "muted", tag: "muted", icon: "minus" },
};

function markHTML(s: TestCaseStatus, size?: "lg"): string {
  const { tone, icon, glyph } = GROUP_LOOK[groupOf(s)];
  const label = caseStatusWord(s);
  return outcomeMarkHTML({ tone, icon, glyph, size, label, attrs: { title: label } });
}

function keyChipHTML(c: Pick<TestCase, "key" | "title" | "status">, withStatus = false): string {
  const look = GROUP_LOOK[groupOf(c.status)];
  return tagHTML(c.key, {
    button: true,
    mono: true,
    size: "sm",
    ...(withStatus ? { tone: look.tag, icon: look.icon ?? "alert" } : {}),
    title: withStatus ? `${c.title} · ${caseStatusWord(c.status)}` : c.title,
    attrs: { "data-tv-open": c.key },
  });
}

const CRITERION_LOOK: Record<CriterionState, { tone: TagTone; icon: string; dashed?: boolean }> = {
  ok: { tone: "ok", icon: "check" },
  waived: { tone: "muted", icon: "arrow-right" },
  part: { tone: "special", icon: "circle-half" },
  wait: { tone: "warn", icon: "user" },
  fail: { tone: "danger", icon: "x" },
  untested: { tone: "muted", icon: "circle", dashed: true },
  none: { tone: "muted", icon: "minus", dashed: true },
};

export function stageReruns(
  stage: { id: string; initial?: boolean; terminal?: boolean; virtual?: boolean } | undefined,
  assigned: Readonly<Record<string, string>> | null | undefined,
  staffed: ReadonlySet<string>,
): boolean {
  if (!stage || stage.initial || stage.terminal || stage.virtual) return false;
  return !!assigned?.[stage.id] || staffed.has(stage.id);
}

function linkButtonHTML(label: string, attrs: Record<string, string | boolean>): string {
  return buttonHTML({ label, variant: "link", attrs });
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
  const head = sectionHeadHTML({
    title: t("lib.tests_view.summary.pass", { pass, total: cases.length }),
    asideHTML: metaLineHTML(
      [
        acs.length ? t("lib.tests_view.summary.proven", { proven, total: acs.length }) : "",
        last
          ? t("lib.tests_view.summary.last_run", {
              when: fmtDayClock(last.ran_at),
              who: input.authorName(last.author, true),
            })
          : "",
      ].filter(Boolean),
      { tag: "span" },
    ),
  });
  if (!acs.length) return `<div class="tv-sum">${head}${barHTML(cases)}</div>`;
  const covering = (key: string) => cases.filter((c) => coversOf(c).includes(key));
  const squares = acs
    .map((a) => {
      const covered = covering(a.key)
        .map((c) => `${c.key}: ${caseStatusWord(c.status)}`)
        .join(" · ");
      return tagHTML(acNumber(a.key), {
        ...CRITERION_LOOK[a.state],
        button: true,
        mono: true,
        pressed: state.criterion === a.key,
        title: [`${a.key} · ${criterionStateLabel(a.state)}`, a.text, covered]
          .filter(Boolean)
          .join("\n"),
        attrs: {
          "data-tv-ac": a.key,
          "aria-label": t("lib.tests_view.criteria.filter", {
            key: a.key,
            state: criterionStateLabel(a.state),
          }),
        },
      });
    })
    .join("");
  const rows = listRowsHTML(
    acs.map((a) => {
      const cs = covering(a.key);
      return {
        size: "sm",
        wrap: "all",
        leadHTML: tagHTML(a.key, {
          ...CRITERION_LOOK[a.state],
          mono: true,
          size: "sm",
          title: criterionStateLabel(a.state),
        }),
        title: a.text,
        ...(cs.length
          ? { tagsHTML: cs.map((c) => keyChipHTML(c, true)).join("") }
          : { meta: criterionStateLabel("none") }),
      };
    }),
  );
  const key = metaLineHTML(
    (
      [
        ["ok", "ok", t("lib.tests_view.criteria.key.ok")],
        ["part", "special", t("lib.tests_view.criteria.key.part")],
        ["wait", "warn", t("lib.tests_view.criteria.key.wait")],
      ] as const
    ).map(([st, tone, label]) => ({
      html: `${glyphHTML({ icon: CRITERION_LOOK[st].icon, tone, size: "sm" })} ${esc(label)}`,
    })),
    { tag: "span", attrs: { "aria-hidden": "true" } },
  );
  return `<div class="tv-sum">
      ${head}
      ${barHTML(cases)}
      <div class="tv-acs-row">
        ${noteHTML({ tag: "span", id: "tv-acs-label", text: t("lib.tests_view.criteria.title") })}
        <div class="tv-chips" role="group" aria-labelledby="tv-acs-label">${squares}</div>
        ${key}
      </div>
      ${disclosureHTML({
        variant: "line",
        open: state.criteriaOpen,
        attrs: { "data-tv-criteria": true },
        summary: t("lib.tests_view.criteria.read"),
        meta: input.criteriaBy
          ? t("lib.tests_view.criteria.written_by", { who: input.criteriaBy })
          : undefined,
        bodyHTML: rows,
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
  return `${formErrorHTML()}
      <div class="form-actions">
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
        grow: true,
        control: inputHTML({
          type: secretIsHidden(s.name) ? "password" : "text",
          attrs: {
            id,
            "data-tv-secret": s.name,
            autocomplete: "off",
            spellcheck: "false",
            required: true,
          },
        }),
      });
    })
    .join("");
  const usable = input.environments.filter((e) => e.allowed);
  const loading = !usable.length && !!input.environmentsLoading;
  const envField = !g.secrets.length
    ? ""
    : loading
      ? noteHTML({
          text: t("lib.tests_view.access.environments_loading"),
          attrs: { role: "status" },
        })
      : usable.length
        ? fieldHTML({
            label: t("lib.tests_view.access.environment"),
            for: `tv-env-${kind}`,
            help: t("lib.tests_view.access.environment_help"),
            control: selectHTML({
              options: usable.map((e) => ({ value: e.id, label: e.label })),
              attrs: { id: `tv-env-${kind}`, "data-tv-env": true },
            }),
          })
        : calloutHTML({
            tone: "warn",
            icon: "warn",
            body: t("lib.tests_view.access.no_environment"),
          });
  const lead = g.secrets.length
    ? t("lib.tests_view.access.lead_secrets", { cases: keys })
    : t("lib.tests_view.access.lead", { cases: keys });
  return `<form class="tv-form form-stack" data-tv-access="${esc(kind)}" novalidate>
      ${noteHTML({ text: lead, tone: "neutral" })}
      ${fields ? `<div class="form-row">${fields}</div>` : ""}
      ${envField}
      ${fieldHTML({
        label: t("lib.tests_view.access.reason"),
        for: `tv-access-why-${kind}`,
        optional: true,
        control: textareaHTML({
          attrs: { id: `tv-access-why-${kind}`, name: "reason", rows: "2" },
        }),
      })}
      ${g.writesData ? noteHTML({ text: t("lib.tests_view.access.writes_data") }) : ""}
      ${formFootHTML(`access:${kind}`, t("lib.tests_view.access.submit", { count: g.cases.length }), g.secrets.length > 0 && !usable.length)}
    </form>`;
}

export function skipFormHTML(g: NeedGroup): string {
  const keys = g.cases.map((c) => c.key).join(", ");
  const kind = g.kind.kind;
  return `<form class="tv-form form-stack" data-tv-skip="${esc(kind)}" novalidate>
      ${fieldHTML({
        label: t("lib.tests_view.skip.reason", { cases: keys }),
        for: `tv-skip-why-${kind}`,
        errorId: `tv-skip-why-${kind}-error`,
        help: t("lib.tests_view.skip.help"),
        control: textareaHTML({
          attrs: { id: `tv-skip-why-${kind}`, name: "reason", rows: "3", required: true },
        }),
      })}
      ${formFootHTML(`skip:${kind}`, t("lib.tests_view.skip.submit", { count: g.cases.length }))}
    </form>`;
}

function needFactsHTML(g: NeedGroup): string {
  const tried = g.tried
    ? noteHTML({
        tag: "span",
        tone: "ok",
        text: g.triedResult
          ? t("lib.tests_view.result.tried", { result: g.triedResult })
          : t("lib.tests_view.needs.tried", { count: g.tried }),
      })
    : "";
  const writes = g.writesData
    ? noteHTML({
        tag: "span",
        tone: "warn",
        text:
          g.writesData === g.cases.length
            ? t("lib.tests_view.needs.writes_all")
            : t("lib.tests_view.needs.writes_some", { count: g.writesData }),
      })
    : "";
  return tried + writes;
}

function needRowHTML(g: NeedGroup, input: TestsViewInput, state: TestsViewState): string {
  const acts = groupActions(g.kind).filter((a) => actionOffered(a, state.canRerun));
  const primary = acts.find((a) => a !== "skip");
  const kind = g.kind.kind;
  let form = "";
  if (!state.readOnly && state.form === `access:${kind}` && acts.includes("access")) {
    form = accessFormHTML(g, input);
  } else if (!state.readOnly && state.form === `skip:${kind}`) form = skipFormHTML(g);
  const row = listRowHTML({
    wrap: "all",
    leadHTML: glyphHTML({ icon: needIcon(g.kind.icon), tone: "warn" }),
    title: needTitle(g.kind),
    badgesHTML: g.cases.map((c) => keyChipHTML(c)).join(""),
    meta: g.labels.join(" · "),
    tagsHTML: needFactsHTML(g),
    actionsHTML: state.readOnly
      ? ""
      : acts.map((a) => actionButtonHTML(a, g, a === primary, state)).join(""),
  });
  return `<div data-kind="${esc(kind)}">${row}${form ? `<div class="row-detail">${form}</div>` : ""}</div>`;
}

export function needsBlockHTML(input: TestsViewInput, state: TestsViewState): string {
  if (state.hand) return handRunnerHTML(state.hand, input);
  const groups = needGroups(input.cases, input.catalog);
  const queued = input.cases.filter((c) => c.status === "queued").length;
  if (!groups.length) {
    if (!queued) return "";
    return calloutHTML({
      tone: "info",
      icon: "play",
      id: "tv-needs",
      body: t("lib.tests_view.needs.running_again", { count: queued }),
      attrs: { role: "status" },
    });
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
    ? metaLineHTML([t("lib.tests_view.needs.code_wrong"), ...shown.map((html) => ({ html }))], {
        cls: "tv-alt",
      })
    : "";
  const head = sectionHeadHTML({
    title: t("lib.tests_view.needs.title"),
    id: "tv-needs-h",
    asideHTML: noteHTML({ tag: "span", text: sub }),
  });
  const rows = groups.map((g) => needRowHTML(g, input, state)).join("");
  return `<section id="tv-needs" aria-labelledby="tv-needs-h">${head}${rowGroupBoxedHTML(rows, { cls: "row-list" })}${alt}</section>`;
}

function passIfHTML(c: TestCase, input: Pick<TestsViewInput, "md">): string {
  if (!c.expected.trim()) return "";
  return calloutHTML({
    tone: "ok",
    icon: "check",
    title: t("lib.tests_view.detail.pass_if"),
    bodyHTML: mdHTML(input.md(c.expected), { compact: true }),
  });
}

export function noteErrorId(key: string, mode: string): string {
  return `tv-note-error-${mode}-${key}`;
}

function verdictBarHTML(
  key: string,
  note: string,
  mode: "hand" | "case",
  chosen?: HandVerdict,
): string {
  const btn = (v: HandVerdict, icon: string, label: string) =>
    buttonHTML({
      label,
      icon,
      size: "sm",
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
      ${inputHTML({
        type: "text",
        cls: "tv-note",
        attrs: {
          value: note,
          "data-tv-note": key,
          "data-mode": mode,
          placeholder: t("lib.tests_view.verdict.note"),
          "aria-label": t("lib.tests_view.verdict.note_label", { key }),
          "aria-describedby": noteErrorId(key, mode),
        },
      })}
    </div>
    ${formErrorHTML({ id: noteErrorId(key, mode) })}`;
}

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
      const v = h.results[k]?.v;
      return tagHTML(k, {
        button: true,
        mono: true,
        size: "sm",
        ...(v ? { tone: GROUP_LOOK[v].tag, icon: GROUP_LOOK[v].icon } : {}),
        attrs: {
          "data-tv-hgo": i,
          "aria-current": i === h.at && !done ? "step" : undefined,
          "aria-label": v ? `${k} · ${caseStatusWord(v)}` : undefined,
        },
      });
    })
    .join("");
  const wrap = (bodyHTML: string, footHTML?: string) =>
    panelHTML({
      id: "tv-needs",
      cls: "tv-hand",
      pad: "md",
      icon: needIcon(h.icon),
      title: t("lib.tests_view.hand.title"),
      statusHTML: noteHTML({ tag: "span", text: h.title }),
      actionsHTML: buttonHTML({
        iconOnly: true,
        icon: "x",
        label: t("lib.tests_view.hand.close"),
        size: "sm",
        variant: "ghost",
        attrs: { "data-tv-hand-close": true },
      }),
      bodyHTML: (h.keys.length > 1 ? `<div class="tv-chips">${dots}</div>` : "") + bodyHTML,
      bodyCls: "tv-stack",
      footHTML,
      attrs: { tabindex: "-1", "aria-label": t("lib.tests_view.hand.title") },
    });
  if (done) {
    const n = handTally(h);
    const parts = [
      n.pass ? t("lib.tests_view.hand.n_pass", { count: n.pass }) : "",
      n.fail ? t("lib.tests_view.hand.n_fail", { count: n.fail }) : "",
      n.waived ? t("lib.tests_view.hand.n_skipped", { count: n.waived }) : "",
    ].filter(Boolean);
    return wrap(
      noteHTML({
        tone: "neutral",
        text: t("lib.tests_view.hand.done", { tally: parts.join(", ") }),
      }) +
        `<div class="tv-chips">
          ${buttonHTML({ label: t("lib.tests_view.hand.save"), size: "sm", variant: "primary", attrs: { "data-tv-hand-save": true } })}
          ${buttonHTML({ label: t("lib.tests_view.hand.review"), size: "sm", attrs: { "data-tv-hgo": "0" } })}
        </div>`,
    );
  }
  const c = byKey.get(h.keys[h.at]);
  if (!c) return "";
  const ticks = new Set(h.ticks[c.key] ?? []);
  const steps = stepsOf(c);
  const mine = h.results[c.key];
  const run = blockingRun(c);
  const checks = steps.length
    ? checkGroupHTML({
        label: t("lib.tests_view.how.steps", { count: steps.length }),
        items: steps.map((label, i) => ({
          label,
          checked: ticks.has(i),
          inputAttrs: { "data-tv-tick": i },
        })),
      })
    : c.description
      ? mdHTML(input.md(c.description), { compact: true })
      : "";
  const head = sectionHeadHTML({
    title: `${c.key} · ${c.title}`,
    level: 4,
    asideHTML: noteHTML({
      tag: "span",
      text: t("lib.tests_view.hand.case_n", { n: h.at + 1, total: h.keys.length }),
    }),
  });
  const pre = c.preconditions ? noteHTML({ text: c.preconditions, size: "sm" }) : "";
  const tried = run?.tried_result
    ? noteHTML({
        text: t("lib.tests_view.result.tried", { result: run.tried_result }),
        size: "sm",
      })
    : "";
  return wrap(
    `<div>${head}${pre}</div>
      <div class="tv-hand-grid">${checks}${passIfHTML(c, input)}</div>
      ${tried}
      <div>${verdictBarHTML(c.key, mine?.note ?? "", "hand", mine?.v)}</div>`,
    `<div class="tv-ends">
        ${buttonHTML({ label: t("lib.tests_view.hand.previous"), variant: "link", disabled: h.at === 0, attrs: { "data-tv-hgo": String(h.at - 1) } })}
        ${handDone(h) ? buttonHTML({ label: t("lib.tests_view.hand.summary"), variant: "link", attrs: { "data-tv-hand-summary": true } }) : ""}
        ${buttonHTML({ label: t("lib.tests_view.hand.next"), variant: "link", disabled: h.at >= h.keys.length - 1, attrs: { "data-tv-hgo": String(h.at + 1) } })}
      </div>`,
  );
}

export type OriginKind = "library" | "reused" | "extends" | "proposed" | "expired" | "discarded";

export function originOf(
  link: TaskLibraryLink | undefined,
): { kind: OriginKind; key: string } | null {
  if (!link) return null;
  if (link.library_case && link.reuse === "library")
    return { kind: "reused", key: link.library_case.key };
  if (link.library_case && link.reuse === "extend")
    return { kind: "extends", key: link.library_case.key };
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
  reused: () => t("lib.tests_view.origin.reused"),
  extends: () => t("lib.tests_view.origin.extends"),
  proposed: () => t("lib.tests_view.origin.proposed"),
  expired: () => t("lib.tests_view.origin.expired"),
  discarded: () => t("lib.tests_view.origin.discarded"),
};

function originText(o: { kind: OriginKind; key: string }): string {
  return [ORIGIN_LABEL[o.kind](), o.key].filter(Boolean).join(" ");
}

export interface TakeCheck {
  label: string;
  expected: string;
  observed: string;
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

const NOT_ACTIONS = new Set(["verify", "note", "beat", "hold", "shot", "viewport", "a11y"]);

function stepHint(s: TakeStep): string {
  if (s.label?.trim()) return s.label.trim();
  if (s.url?.trim()) return s.url.trim();
  const target = s.target ?? "";
  const m = /name="((?:[^"\\]|\\.)*)"/.exec(target) ?? /^text="((?:[^"\\]|\\.)*)"$/.exec(target);
  if (m) return m[1];
  return (s.key ?? s.text ?? "").trim();
}

const CASE_KEY = /^[A-Za-z]{1,8}-?\d+$/;

function isCaseKey(s: string): boolean {
  return CASE_KEY.test(s);
}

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

function isPlayable(a: TvAttachment | undefined): a is TvAttachment {
  return !!a && (/^video\//.test(a.mime_type ?? "") || /\.(mp4|webm|mov)$/i.test(a.filename));
}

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
    video: { "aria-label": t("lib.tests_view.result.video") },
    tracksHTML: vtt,
  });
}

function firstText(...texts: Array<string | undefined>): string {
  return texts.map((x) => x?.trim() ?? "").find(Boolean) ?? "";
}

export function resultRun(c: Pick<TestCase, "runs" | "status">): TestCaseRun | undefined {
  return newestRuns(c).find((r) => r.verdict === c.status);
}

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

function quotedForm(s: string): string {
  return s
    .trim()
    .replace(/^["'“”‘’«»]+|["'“”‘’«».!?]+$/gu, "")
    .trim()
    .toLowerCase();
}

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
  if (/[.!?]\s*;|;\s*\p{Lu}/u.test(s)) return "";
  if (s.includes(";") && checks.length) {
    const quoted = checks.map((k) => `${k.label}\n${k.observed}`.toLowerCase());
    const parts = s.split(";").map(quotedForm);
    if (parts.every((p) => p && quoted.some((q) => q.includes(p)))) return "";
  }
  return s;
}

function byHTML(r: TestCaseRun, input: TestsViewInput): string {
  return metaLineHTML(
    [
      r.author ? input.authorName(r.author) : "",
      t("lib.tests_view.result.round", { n: runRound(r, input.visits) }),
      runAgoLabel(r.ran_at),
    ].filter(Boolean),
    { tag: "span" },
  );
}

function checksHTML(c: TestCase, r: TestCaseRun | undefined, input: TestsViewInput, seek: boolean) {
  const head = noteHTML({ tag: "h4", strong: true, text: t("lib.tests_view.result.checks") });
  const st = r ? input.checks(r) : null;
  if (st?.state === "loading") {
    return `<div aria-busy="true">${head}${skeletonHTML({ lines: 3 })}</div>`;
  }
  const measured = st?.state === "ready" ? st.checks : [];
  const list: TakeCheck[] = measured.length
    ? measured
    : c.expected.trim()
      ? [{ label: c.expected.trim(), expected: "", observed: "", at: null }]
      : [];
  if (!list.length) return "";
  const ok = r?.verdict === "pass" || (!r && c.status === "pass");
  const items = checkResultsHTML(
    list.map((k) => {
      const clock = k.at !== null ? clockLabel(k.at) : "";
      return {
        label: k.label,
        state: ok ? "ok" : "none",
        action:
          clock && seek
            ? {
                label: clock,
                title: t("lib.tests_view.result.seek"),
                attrs: {
                  "data-tv-seek": k.at,
                  "aria-label": t("lib.tests_view.result.seek_to", { at: clock, check: k.label }),
                },
              }
            : undefined,
      };
    }),
  );
  return `<div>${head}${items}</div>`;
}

function evidenceRowHTML(c: TestCase, r: TestCaseRun | undefined, input: TestsViewInput): string {
  const video = r ? videoHTML(c, r, input) : "";
  const media = video || (r?.capture_attachment_ids.length ? input.capturesHTML(r, true) : "");
  const checks = checksHTML(c, r, input, !!video);
  if (!media && !checks) return "";
  return `<div class="tv-evidence">${media ? `<div>${media}</div>` : ""}${checks}</div>`;
}

const RESULT_MARK = { ok: "pass", danger: "fail", warn: "blocked" } as const;

function resultBlockHTML(o: {
  tone: keyof typeof RESULT_MARK;
  title: string;
  sub: string;
  body: string[];
  actions?: string;
}): string {
  const body = o.body.filter(Boolean).join("");
  return calloutHTML({
    tone: o.tone,
    size: "lg",
    wide: true,
    level: 3,
    markHTML: markHTML(RESULT_MARK[o.tone], "lg"),
    title: o.title,
    metaHTML: o.sub,
    bodyHTML: body ? `<div class="tv-stack">${body}</div>` : undefined,
    actionsHTML: o.actions,
    attrs: { "data-tv-result": o.tone },
  });
}

const saidHTML = (text: string) => (text ? noteHTML({ text, size: "sm", tone: "neutral" }) : "");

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
  return resultBlockHTML({
    tone: "warn",
    title: t("lib.tests_view.result.blocked"),
    sub: noteHTML({ tag: "span", text: needTitle(kind) }),
    body: [
      saidHTML(labels.join(" ")),
      tried ? noteHTML({ text: tried, size: "sm" }) : "",
      run?.writes_data
        ? noteHTML({ text: t("lib.tests_view.detail.writes_data"), size: "sm" })
        : "",
    ],
    actions: state.readOnly
      ? ""
      : offered.map((a, i) => button(a, i === 0 && a !== "skip")).join(""),
  });
}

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
      return resultBlockHTML({
        tone: "ok",
        title: t("lib.tests_view.result.pass"),
        sub: by,
        body: [saidHTML(said), evidenceRowHTML(c, ev, input)],
      });
    }
    const exp = c.expected.trim();
    const saw = firstText(r?.observed, r?.note);
    const compared =
      exp || saw
        ? factsHTML(
            [
              { label: t("lib.tests_view.result.expected"), value: exp || "—" },
              { label: t("lib.tests_view.result.saw"), value: saw || "—" },
            ],
            { layout: "stacked" },
          )
        : "";
    return resultBlockHTML({
      tone: "danger",
      title: t("lib.tests_view.result.fail"),
      sub: by,
      body: [compared, evidenceRowHTML(c, evidenceRun(c, has), input)],
    });
  }
  if (g === "blocked") return blockedResultHTML(c, input, state);
  if (g === "waived") {
    const w = waiver(c);
    return calloutHTML({
      tone: "info",
      icon: "arrow-right",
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
  return noteHTML({ text, size: "sm" });
}

export function howStartsOpen(
  c: Pick<TestCase, "key" | "status">,
  state: Pick<TestsViewState, "hand">,
): boolean {
  return c.status === "blocked" || !!state.hand?.keys.includes(c.key);
}

function howHTML(c: TestCase, input: TestsViewInput, state: TestsViewState): string {
  const steps = stepsOf(c);
  const open = state.how.get(c.key) ?? howStartsOpen(c, state);
  const lead = (label: string) => `<b>${esc(label)}</b>`;
  const pre = c.preconditions?.trim()
    ? `<p>${lead(t("lib.tests_view.how.before"))} ${esc(c.preconditions.trim())}</p>`
    : "";
  const desc = c.description.trim() && !pre ? input.md(c.description) : "";
  const list = steps.length ? `<ol>${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : "";
  const passIf = c.expected.trim()
    ? `<p>${lead(t("lib.tests_view.detail.pass_if"))}</p>${input.md(c.expected)}`
    : "";
  const body = pre + desc + list + passIf;
  return disclosureHTML({
    variant: "row",
    inset: true,
    open,
    attrs: { "data-tv-how": c.key },
    summary: t("lib.tests_view.how.title"),
    meta: steps.length ? t("lib.tests_view.how.steps", { count: steps.length }) : undefined,
    bodyHTML: body
      ? mdHTML(body, { compact: true })
      : noteHTML({ text: t("lib.tests_view.detail.no_steps") }),
  });
}

const PRIORITY_META: Record<TestCase["priority"], () => string> = {
  low: () => t("lib.tests_view.meta.priority.low"),
  medium: () => t("lib.tests_view.meta.priority.medium"),
  high: () => t("lib.tests_view.meta.priority.high"),
  critical: () => t("lib.tests_view.meta.priority.critical"),
};

function roundsHTML(c: TestCase, input: TestsViewInput): string {
  const cells = [...caseRounds(c, input.visits)].sort((a, b) => a[0] - b[0]);
  if (!cells.length) return "";
  const words = cells.map(([n, cell]) =>
    t("lib.tests_view.meta.round", { n, verdict: caseStatusWord(cell.last) }),
  );
  return `<span class="tv-rounds">${esc(t("lib.tests_view.meta.rounds"))} ${outcomeStripHTML(
    cells.map(([, cell], i) => ({ tone: GROUP_LOOK[groupOf(cell.last)].tone, tip: words[i] })),
    { size: "xs", label: words.join(", ") },
  )}</span>`;
}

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
  return `<span>${buttonHTML({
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
  const rounds = roundsHTML(c, input);
  const line = metaLineHTML([
    ...(o ? [originText(o)] : []),
    covers.length
      ? t("lib.tests_view.meta.covers", { keys: covers.join(", ") })
      : t("lib.tests_view.meta.covers_none"),
    Object.hasOwn(PRIORITY_META, c.priority)
      ? PRIORITY_META[c.priority]()
      : priorityLabel(c.priority),
    ...(rounds ? [{ html: rounds }] : []),
  ]);
  return `<div class="tv-ends">${line}${moreHTML(c, index, input, state)}</div>`;
}

function runsLogHTML(c: TestCase, runs: TestCaseRun[], input: TestsViewInput): string {
  return logHTML({
    key: `case-runs:${input.taskId}:${c.key}`,
    label: t("lib.tests_view.more.runs", { count: runs.length }),
    entries: runs.map((r) => ({
      key: r.id,
      at: r.ran_at,
      title: caseStatusWord(r.verdict),
      meta: [
        t("lib.tests_view.list.round_short", { n: runRound(r, input.visits) }),
        r.author && input.authorName(r.author),
      ]
        .filter(Boolean)
        .join(" · "),
      detail: r.observed,
      bodyHTML: input.runHTML(r),
    })),
  });
}

function techHTML(c: TestCase, input: TestsViewInput): string {
  const runs = newestRuns(c);
  const last = runs.at(0);
  if (!last) return "";
  const sawTitle = last.author.startsWith("agent:")
    ? t("lib.tests_view.detail.saw")
    : t("lib.tests_view.detail.seen");
  const head = (text: string) => noteHTML({ tag: "h4", strong: true, text });
  const note =
    last.observed && last.note
      ? disclosureHTML({
          variant: "code",
          summary: t("lib.tests_view.detail.full_note"),
          bodyHTML: mdHTML(input.md(last.note), { compact: true }),
        })
      : "";
  const oldest = [...runs].reverse();
  const history = outcomeStripHTML(
    oldest.map((r) => ({
      tone: GROUP_LOOK[groupOf(r.verdict)].tone,
      tip: [
        `${t("lib.tests_view.list.round_short", { n: runRound(r, input.visits) })} · ${caseStatusWord(r.verdict)} · ${input.authorName(r.author)}`,
        r.observed,
      ]
        .filter(Boolean)
        .join("\n"),
    })),
    { label: oldest.map((r) => caseStatusWord(r.verdict)).join(", ") },
  );
  return disclosureHTML({
    variant: "row",
    inset: true,
    cls: "tv-tech",
    open: true,
    attrs: { "data-tv-tech": c.key },
    summary: t("lib.tests_view.more.runs", { count: runs.length }),
    bodyHTML: `<div class="tv-stack">
        <div>${head(sawTitle)}${saidHTML(last.observed || last.note || t("lib.tests_view.detail.no_observed"))}${note}</div>
        <div>${head(t("lib.tests_view.detail.history"))}${history}</div>
        ${runsLogHTML(c, runs, input)}
      </div>`,
  });
}

function manualPanelHTML(c: TestCase, input: TestsViewInput): string {
  return panelHTML({
    size: "sm",
    cls: "tv-manual",
    title: t("lib.tests_view.more.manual"),
    bodyHTML: verdictBarHTML(c.key, "", "case") + input.manualHTML(c),
  });
}

export function caseDetailHTML(
  c: TestCase,
  index: number,
  input: TestsViewInput,
  state: TestsViewState,
): string {
  const manual = !state.readOnly && state.manual.has(c.key) ? manualPanelHTML(c, input) : "";
  const tech = state.tech.has(c.key) ? techHTML(c, input) : "";
  return `<div class="row-detail tv-stack" id="tv-detail-${esc(c.key)}">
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
  const row = listRowHTML({
    as: "button",
    expanded: open,
    wrap: open ? "all" : true,
    leadHTML: markHTML(c.status) + noteHTML({ tag: "span", mono: true, text: c.key }),
    title: c.title,
    badgesHTML: o ? tagHTML(originText(o), { size: "sm" }) : "",
    attrs: { "data-tv-toggle": c.key, "aria-controls": `tv-detail-${c.key}` },
  });
  return `<div class="tc-case" id="tc-${esc(c.key)}" data-key="${esc(c.key)}" data-group="${groupOf(c.status)}">${row}${
    open ? caseDetailHTML(c, index, input, state) : ""
  }</div>`;
}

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
        more = listRowHTML({
          as: "button",
          title: t("lib.tests_view.list.more_passed", {
            count: rest.length,
            keys: rest.map((c) => c.key).join(", "),
          }),
          dim: true,
          wrap: "all",
          size: "sm",
          attrs: { "data-tv-pass-all": true },
        });
      }
      const inLibrary =
        g.group === "pass" && input.links
          ? g.cases.filter((c) => input.links?.[c.id]?.library_case).length
          : 0;
      const head = groupHeadHTML({
        band: true,
        level: 4,
        title: groupLabel(g.group),
        meta: [
          String(g.cases.length),
          inLibrary ? t("lib.tests_view.list.in_library", { count: inLibrary }) : "",
        ]
          .filter(Boolean)
          .join(" · "),
      });
      return `${head}${rows.map((c) => caseRowHTML(c, all.indexOf(c), input, state)).join("")}${more}`;
    })
    .join("");
  const aside = filter
    ? noteHTML({
        tag: "span",
        html: `${esc(t("lib.tests_view.list.covering", { key: filter.key }))} · ${linkButtonHTML(t("lib.tests_view.list.show_all"), { "data-tv-ac": filter.key })}`,
        attrs: { role: "status" },
      })
    : "";
  const filterText = filter
    ? noteHTML({ size: "sm", html: `<b>${esc(filter.key)}</b> ${esc(filter.text)}` })
    : "";
  const body = all.length
    ? rowGroupBoxedHTML(groups, { cls: "row-list" })
    : emptyStateHTML({ size: "inline", dashed: true, body: t("lib.tests_view.list.empty") });
  return `<section aria-labelledby="tv-cases-h">
      ${sectionHeadHTML({ title: t("lib.tests_view.list.heading"), id: "tv-cases-h", count: all.length || undefined, asideHTML: aside, actionsHTML: state.toolsHTML })}
      ${state.notesHTML}
      <div class="tc-add-slot"></div>
      ${filterText}
      ${body}
    </section>`;
}

export function testsViewHTML(input: TestsViewInput, state: TestsViewState): string {
  const summary = input.cases.length ? testsSummaryHTML(input, state) : "";
  return `${summary}${needsBlockHTML(input, state)}${caseListHTML(input, state)}`;
}

export function testsTabCount(cases: ReadonlyArray<Pick<TestCase, "status">>): {
  n: number;
  warn: boolean;
} {
  const blocked = cases.filter((c) => c.status === "blocked").length;
  return blocked ? { n: blocked, warn: true } : { n: cases.length, warn: false };
}

export function testsTabName(c: { n: number; warn: boolean }): string {
  if (!c.n) return t("lib.tests_view.tab.plain");
  return c.warn
    ? t("lib.tests_view.tab.blocked", { count: c.n })
    : t("lib.tests_view.tab.cases", { count: c.n });
}

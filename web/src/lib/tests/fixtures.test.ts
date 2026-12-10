// Fixtures for the Pruebas view tests: shapes from lib/tests-api.ts with the plan's numbers. A
// .test.ts file so the i18n guard does not read its sample text as UI copy; it checks itself below.

import { describe, expect, it } from "vitest";

import type {
  Batch,
  CasePage,
  EnvRef,
  Environment,
  LibraryCaseRow,
  LibraryResponse,
  ProjectEntry,
  RunSquare,
  Square,
  StepView,
  Summary,
} from "../tests-api";

export const NOW = new Date(2026, 11, 9, 15, 30);
export const at = (d: number, h = 3, m = 0): string => new Date(2026, 11, d, h, m).toISOString();

export const STAGING: EnvRef = {
  id: "e1",
  label: "Staging",
  kind: "project",
  is_production: false,
};
export const PROD: EnvRef = { id: "e2", label: "Production", kind: "project", is_production: true };

export function square(kind: Square["kind"], d: number, extra: Partial<Square> = {}): Square {
  return {
    batch_id: `b${d}`,
    kind,
    passed: kind === "ok" ? 6 : 5,
    total: 6,
    at: at(d),
    trigger: "schedule",
    trigger_ref: "",
    task_id: "",
    board_id: "",
    failed_keys: kind === "bad" ? ["EV-15"] : [],
    blocked_keys: [],
    ...extra,
  };
}

export const runSq = (o: RunSquare["outcome"], d: number, id = `r${d}`): RunSquare => ({
  run_id: id,
  batch_id: `b${d}`,
  outcome: o,
  at: at(d),
});

export function librarySummary(): Summary {
  return {
    mode: "library",
    library: {
      pass_rate_30d: { passed: 97, total: 100 },
      breaks: {
        stopped: 4,
        escaped: 1,
        escaped_last: {
          case_key: "EV-15",
          environment: "Staging",
          batch_id: "b28",
          collection_name: "Smoke",
          at: new Date(2026, 10, 28, 3, 0).toISOString(),
        },
      },
      critical: { covered: 3, total: 4, missing: [{ id: "f9", name: "Downloads" }] },
      rows: [
        {
          collection_id: "c1",
          collection_name: "Smoke",
          environment: STAGING,
          trigger: "deploy",
          schedule: "",
          schedule_tz: "",
          squares: [square("ok", 5), square("bad", 6), square("ok", 9)],
          last: square("ok", 9),
        },
        {
          collection_id: "c2",
          collection_name: "Nightly",
          environment: PROD,
          trigger: "manual",
          schedule: "",
          schedule_tz: "",
          squares: [],
          last: null,
        },
      ],
      failing: [
        {
          case_id: "k14",
          key: "EV-14",
          title: "Session per store",
          environment: STAGING,
          outcome: "fail",
          since: at(9),
          history: [runSq("pass", 7), runSq("fail", 9)],
          need_kind: "",
          need_label: "",
          action: "video",
          action_ref: "r9",
        },
        {
          case_id: "k3",
          key: "EV-3",
          title: "Sign in with SSO",
          environment: STAGING,
          outcome: "blocked",
          since: at(8),
          history: [runSq("blocked", 8)],
          need_kind: "account",
          need_label: "",
          action: "account",
          action_ref: "",
        },
      ],
    },
    tasks: tasksPart(),
    todo: [
      {
        kind: "critical_feature_without_cases",
        args: { feature: "Downloads" },
        href_tab: "biblioteca",
      },
      { kind: "candidates_pending", args: { count: 4, tasks: "SHOP-3039" }, href_tab: "revisar" },
      { kind: "something_new", args: {}, href_tab: "" },
    ],
  };
}

function tasksPart(): Summary["tasks"] {
  return {
    cases: 105,
    passed_with_video: 55,
    waived: 20,
    rounds: { total: 19, with_fail: 5, tasks: 8 },
    blocked: {
      total: 26,
      by_kind: [
        { kind: "account", count: 9 },
        { kind: "environment", count: 7 },
        { kind: "device", count: 6 },
        { kind: "third_party_account", count: 3 },
        { kind: "judgment", count: 1 },
      ],
    },
    runs: { total: 70, with_video: 24, tasks: 5 },
    rows: [
      {
        task_id: "t1",
        board_id: "bd",
        task_key: "SHOP-3043",
        title: "Login with SSO",
        stage: "review",
        stage_label: "Review",
        terminal: false,
        rounds: [
          { round: 1, pass: 3, fail: 1, blocked: 0, waived: 0, at: at(7), kind: "bad" },
          { round: 2, pass: 4, fail: 0, blocked: 0, waived: 1, at: at(8), kind: "ok" },
        ],
        untested_cases: 0,
      },
      {
        task_id: "t2",
        board_id: "bd",
        task_key: "SHOP-9002",
        title: "Old one",
        stage: "done",
        stage_label: "Done",
        terminal: true,
        rounds: [],
        untested_cases: 3,
      },
    ],
    failing: [
      {
        test_case_id: "tc1",
        key: "TC-2",
        title: "Cancel on the card",
        task_id: "t1",
        board_id: "bd",
        task_key: "SHOP-3043",
        outcome: "blocked",
        since: at(8),
        need_kind: "device",
        history: ["pass", "blocked", "waived"],
      },
    ],
  };
}

export function tasksSummary(): Summary {
  return {
    mode: "tasks",
    library: null,
    tasks: tasksPart(),
    todo: [
      {
        kind: "task_closed_untested",
        args: { task_id: "t2", board_id: "bd", task_key: "SHOP-9002", cases: 3 },
        href_tab: "tarea",
      },
    ],
  };
}

export function caseRow(id: string, extra: Partial<LibraryCaseRow> = {}): LibraryCaseRow {
  return {
    id,
    key: `EV-${id}`,
    title: `Case ${id}`,
    outcome: "pass",
    safe_for_prod: false,
    has_take: true,
    history: [runSq("pass", 8), runSq("pass", 9)],
    envs: [
      { environment_id: "e1", runs_here: true, outcome: "pass" },
      { environment_id: "e2", runs_here: false, outcome: null },
    ],
    collection_ids: [],
    ...extra,
  };
}

export function library(): LibraryResponse {
  return {
    primary_environment: STAGING,
    environments: [STAGING, PROD],
    counts: { all: 4, failing: 1, archived: 0 },
    features: [
      {
        id: "f1",
        name: "Sign-in",
        critical: true,
        status: "active",
        passing: 1,
        total: 2,
        cases: [caseRow("1"), caseRow("2", { outcome: "fail" })],
      },
      {
        id: "f2",
        name: "Downloads",
        critical: true,
        status: "active",
        passing: 0,
        total: 0,
        cases: [],
      },
    ],
    no_feature: [caseRow("3"), caseRow("4", { has_take: false, outcome: null, history: [] })],
  };
}

export function step(i: number, extra: Partial<StepView> = {}): StepView {
  return {
    index: i,
    kind: "click",
    label: `Step ${i + 1}`,
    start_ms: i * 3000,
    end_ms: i * 3000 + 2500,
    wait_cut_ms: 0,
    shot_artifact_ids: [],
    ran: true,
    error: "",
    checks: [],
    ...extra,
  };
}

const baseRun = {
  id: "r9",
  workspace_id: "w",
  batch_id: "b9",
  case_id: "k14",
  case_key: "EV-14",
  case_title: "Session per store",
  environment_id: "e1",
  position: 0,
  status: "fail",
  checks: null,
  failures: null,
  error: "",
  duration_ms: 48000,
  video_id: "v9",
  take_id: "tk9",
  chapters_id: "",
  poster_id: "",
  shot_ids: null,
  created_at: at(9),
  started_at: at(9),
  finished_at: at(9),
  outcome: "fail",
  outcome_cause: "",
  timeline: [],
  writes: [],
};

export function casePage(over: Partial<CasePage> = {}): CasePage {
  return {
    case: {
      id: "k14",
      workspace_id: "w",
      project_id: "p1",
      key: "EV-14",
      title: "Session per store",
      description: "",
      steps: "",
      expected: "",
      priority: "medium",
      tags: null,
      has_take: true,
      take_source: "agent",
      take_updated_at: new Date(2026, 11, 2, 10, 0).toISOString(),
      source_task_id: "",
      source_case_key: "",
      status: "fail",
      last_run_at: at(9),
      created_by: "",
      updated_by: "",
      created_at: at(1),
      updated_at: at(1),
      safe_for_prod: false,
      feature_id: "f1",
      state: "library",
      source_test_case_id: "",
    },
    feature: { id: "f1", name: "Sign-in", critical: true },
    collections: [
      { id: "c1", name: "Smoke" },
      { id: "c2", name: "Nightly" },
    ],
    runs_on: [
      { environment: STAGING, via: ["c1"] },
      { environment: PROD, via: ["c1"] },
    ],
    secrets_used: ["QA_EMAIL", "QA_PASSWORD"],
    origin: {
      task_id: "t1",
      board_id: "bd",
      task_key: "SHOP-3039",
      test_case_key: "TC-4",
      approved_at: new Date(2026, 11, 2, 9, 0).toISOString(),
      approved_by: "ana",
      candidate_id: "cd1",
    },
    results: [
      {
        environment: STAGING,
        latest: {
          environment_id: "e1",
          run_id: "r9",
          batch_id: "b9",
          outcome: "fail",
          finished_at: at(9),
          since: at(9),
          last_pass_run_id: "r8",
          last_pass_at: at(8),
        },
        history: [runSq("pass", 6), runSq("pass", 7), runSq("pass", 8), runSq("fail", 9)],
      },
      { environment: PROD, latest: null, history: [] },
    ],
    selected: {
      environment_id: "e1",
      run: baseRun as unknown as NonNullable<CasePage["selected"]>["run"],
      batch: {
        id: "b9",
        collection_id: "c2",
        collection_name: "Nightly",
        trigger: "schedule",
        trigger_ref: "",
        created_by: "",
        task_id: "",
        board_id: "",
      },
      band: {
        outcome: "fail",
        code: "check_failed",
        args: { step: 1, check: "The session is kept for 4242" },
        since: at(9),
        last_pass: { run_id: "r8", at: at(8) },
        changed_since_pass: [
          {
            batch_id: "bd1",
            trigger: "deploy",
            trigger_ref: "web-app@8c1f2a0",
            url: "https://github.com/acme/app/commit/8c1f2a0",
            at: at(8, 12),
          },
        ],
        task_opened: { task_id: "t9", board_id: "bd", task_key: "SHOP-3051" },
      },
      steps: [
        step(0, { wait_cut_ms: 2400 }),
        step(1, {
          checks: [
            {
              label: "Back on /home/4242",
              expected: "",
              observed: "",
              pass: true,
              measured: true,
              metric: "",
              value: null,
            },
            {
              label: "The session is kept for 4242",
              expected: "Signed in on 4242",
              observed: "Login button shown",
              pass: false,
              measured: true,
              metric: "",
              value: null,
            },
          ],
        }),
        step(2, {
          ran: false,
          checks: [
            {
              label: "4343 is signed out",
              expected: "",
              observed: "",
              pass: null,
              measured: false,
              metric: "",
              value: null,
            },
          ],
        }),
      ],
      findings: [
        {
          kind: "console",
          text: "TypeError: x is undefined",
          url: "",
          status: 0,
          count: 27,
          steps: [1],
        },
      ],
      video_id: "v9",
      poster_id: "",
      take_id: "tk9",
      report_md: "Ran the take.",
    },
    ...over,
  };
}

export function batch(extra: Partial<Batch> = {}): Batch {
  return {
    id: "b1",
    workspace_id: "w",
    environment_id: "e1",
    trigger: "schedule",
    trigger_ref: "",
    status: "done",
    total: 6,
    passed: 6,
    failed: 0,
    blocked: 0,
    errored: 0,
    canceled: 0,
    not_run: 0,
    runner: "",
    error: "",
    created_by: "",
    created_at: at(9),
    started_at: at(9),
    finished_at: at(9),
    base_url: "",
    source_branch: "",
    source_commit: "",
    sandbox_status: "",
    sandbox_phase: "",
    sandbox_error: "",
    sandbox_reason: "",
    safe_only: false,
    task_id: "",
    task_key: "",
    board_id: "",
    collection_id: "c1",
    collection_name: "Smoke",
    kind: "ok",
    duration_ms: 290000,
    environment_label: "Staging",
    environment_kind: "project",
    environment_is_production: false,
    ...extra,
  };
}

export function environment(extra: Partial<Environment> = {}): Environment {
  return {
    id: "e1",
    workspace_id: "w",
    kind: "project",
    project_id: "p1",
    project_name: "pwa",
    project_environment_id: "pe1",
    name: "staging",
    display_name: "Staging",
    base_url: "https://dev.web-app.example.com",
    is_production: false,
    allowed_hosts: null,
    secret_names: null,
    schedule: "",
    schedule_tz: "",
    on_deploy: false,
    schedule_project_id: "",
    schedule_tag: "",
    last_scheduled_at: null,
    created_by: "",
    created_at: at(1),
    updated_at: at(1),
    deploy: null,
    sandbox: null,
    collections: [{ id: "c1", name: "Smoke", trigger: "deploy" }],
    ...extra,
  };
}

export function project(extra: Partial<ProjectEntry> = {}): ProjectEntry {
  return {
    id: "p1",
    name: "web-app",
    tasks_with_tests: 8,
    library_cases: 34,
    library_passing: 31,
    task_cases: 105,
    task_cases_with_video: 55,
    blocked_runs: 26,
    candidates_pending: 4,
    collections: 3,
    shared: [],
    attention: [],
    score: 1,
    ...extra,
  };
}

describe("fixtures", () => {
  it("keep the plan's numbers consistent", () => {
    const t = tasksSummary().tasks;
    expect(t.blocked.by_kind.reduce((n, k) => n + k.count, 0)).toBe(t.blocked.total);
    const lib = library();
    const rows = [...lib.features.flatMap((f) => f.cases), ...lib.no_feature];
    expect(rows).toHaveLength(lib.counts.all);
  });
});

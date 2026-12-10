// Types and wrappers for the Pruebas (tests) API, documented in docs/evidence.md. The UI was
// renamed but the routes stay under /evidence/. Every view calls the new routes through this
// module only.
//
// Arrays in the new response shapes are always present (never null); fields of the older Case, Run and
// Batch JSON keep their nullable/optional spelling.
import { api, ApiError } from "./api";

// ---------------------------------------------------------------- enums

/** What a result means for a case: the five states of the case page. `flaky` is rendered but nothing writes it yet. */
export type Outcome = "pass" | "fail" | "blocked" | "flaky" | "not_run";
/** A batch's square: `none` = nothing could run (gray). */
export type SquareKind = "ok" | "bad" | "warn" | "none";
export type EnvKind = "project" | "standalone" | "sandbox";
export type CaseState = "library" | "candidate" | "draft" | "archived" | "retired";
export type CaseStatus =
  "draft" | "ready" | "queued" | "running" | "pass" | "fail" | "blocked" | "error" | "canceled";
export type RunStatus = "queued" | "running" | "pass" | "fail" | "blocked" | "error" | "canceled";
export type BatchStatus = "queued" | "running" | "done" | "canceled" | "error";
export type BatchTrigger =
  "manual" | "schedule" | "deploy" | "api" | "recording" | "agent" | "candidate";
export type Priority = "low" | "medium" | "high" | "critical";
/** A task test case's run verdict (test_case_runs.verdict). */
export type TaskVerdict = "pass" | "fail" | "blocked" | "waived";

export type CollectionMode = "pick" | "all";
/** `task` is reserved and refused by the API in this release. */
export type CollectionTrigger = "deploy" | "schedule" | "manual";
export type OnFail = "task" | "warn";
export type PresetDays = "daily" | "weekdays" | "mondays";

export type FeatureStatus = "active" | "proposed";

export type CandidateSuggestion = "add" | "merge" | "add_merged" | "discard" | "blocked";
export type CandidateState = "pending" | "approved" | "merged" | "discarded" | "expired";
export type MainResult = "pending" | "pass" | "fail" | "not_run";
export type ProdSafeCode = "read_only" | "writes" | "side_effect_step" | "not_verified";
export type CandidateReasonCode =
  | "main_passed" // {passed, total}
  | "main_failed" // {passed, total, check}
  | "main_not_run" // {why: no_sandbox | not_merged | sandbox_failed | no_init_script | no_preview_port | sandbox_unavailable}
  | "main_pending"
  | "same_as_library" // {key}
  | "same_as_candidate" // {test_case_key, task_key}
  | "pair_same_steps" // {keys: string[]}
  | "no_recording"; // {why: waived | blocked | no_take}
export type DecisionAction =
  "approve" | "merge" | "add_new" | "approve_merged" | "separate" | "discard";
export type BulkAction = "approve" | "discard";

export type BandCode =
  "passed" | "check_failed" | "step_failed" | "blocked" | "app_unavailable" | "runner_failed";
/** Corridas filter chips. */
export type BatchWhere = "all" | "staging" | "production" | "branches";
export type LibraryFilter = "all" | "failing" | "archived";
export type CandidateListState = "pending" | "decided";

/** Known `Notice.kind` values: projects list `attention` and Resumen `todo`. */
export type AttentionKind = "case_failing" | "candidates" | "flaky" | "closed_untested";
export type TodoKind =
  "critical_feature_without_cases" | "task_closed_untested" | "candidates_pending";

// Server catalog keys (internal/i18n), not web ones: built from parts so the web i18n guard does not
// look for them in the dashboard catalog.
const storeErr = <N extends string>(name: N) => `evidence.errors.${name}` as const;

/** `code` of an error body (`ApiError.body.code`) that the UI branches on. */
export const ERR = {
  collectionChanged: storeErr("collection_changed"),
  collectionAllMode: storeErr("collection_all_mode"),
  collectionEnvInvalid: storeErr("collection_env_invalid"),
  collectionNameTaken: storeErr("collection_name_taken"),
  triggerTaskDeferred: storeErr("trigger_task_deferred"),
  featureNameTaken: storeErr("feature_name_taken"),
  stateTransition: storeErr("state_transition"),
  candidateDecided: storeErr("candidate_decided"),
  candidateNoRecording: storeErr("candidate_no_recording"),
  candidateUndoStale: storeErr("candidate_undo_stale"),
  caseFromTaskExists: storeErr("case_from_task_exists"),
  caseDuplicate: storeErr("case_duplicate"),
  scheduleInCollections: storeErr("schedule_in_collections"),
  projectNotFound: "api.evidence.errors.project_not_found",
} as const;

/** The catalog key of a failed call ("" when the error carries none). */
export function errorCode(err: unknown): string {
  if (!(err instanceof ApiError)) return "";
  const body = err.body as { code?: unknown } | undefined;
  return typeof body?.code === "string" ? body.code : "";
}

// ---------------------------------------------------------------- shared shapes

export interface EnvRef {
  id: string;
  label: string;
  kind: EnvKind;
  is_production: boolean;
}

/** One batch as a square of a strip. `failed_keys`/`blocked_keys` hold at most 5 each, by position. */
export interface Square {
  batch_id: string;
  /** queued/running: the counts are partial and `kind` is no result yet. Older daemons omit it. */
  status?: BatchStatus;
  kind: SquareKind;
  passed: number;
  total: number;
  at: string;
  trigger: BatchTrigger;
  trigger_ref: string;
  task_id: string;
  board_id: string;
  failed_keys: string[];
  blocked_keys: string[];
}

/** One run of one case. */
export interface RunSquare {
  run_id: string;
  batch_id: string;
  outcome: Outcome;
  at: string;
}

/** Something to tell the person; the UI translates `kind` with `args`. */
export interface Notice {
  kind: AttentionKind | TodoKind | (string & {});
  args: Record<string, string | number>;
  /** Tab slug the notice links to: resumen | biblioteca | revisar | tarea. */
  href_tab: string;
}

export interface Permission {
  allowed: boolean;
  reason?: string;
}

export interface KeyRef {
  id: string;
  key: string;
}

export interface NameRef {
  id: string;
  name: string;
}

// ---------------------------------------------------------------- cases and runs

export interface LatestResult {
  run_id: string;
  status: RunStatus;
  finished_at: string | null;
  poster_id: string;
}

/** Last result of a case on one environment (evidence_case_results). */
export interface CaseResult {
  environment_id: string;
  run_id: string;
  batch_id: string;
  outcome: Outcome;
  finished_at: string;
  since: string;
  last_pass_run_id: string;
  last_pass_at: string | null;
}

/** A library case (evidence_cases) as the API returns it. */
export interface Case {
  id: string;
  workspace_id: string;
  project_id: string;
  key: string;
  title: string;
  description: string;
  steps: string;
  expected: string;
  priority: Priority;
  tags: string[] | null;
  take?: unknown;
  has_take: boolean;
  take_source: "agent" | "task" | "upload" | "";
  take_updated_at: string | null;
  source_task_id: string;
  source_case_key: string;
  /** Worst outcome across environments, ignoring not_run. */
  status: CaseStatus;
  last_run_at: string | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  latest?: Record<string, LatestResult>;
  safe_for_prod: boolean;
  feature_id: string;
  state: CaseState;
  source_test_case_id: string;
  /** Key = environment id. */
  results?: Record<string, CaseResult>;
}

export interface Check {
  label: string;
  expected: string;
  observed: string;
  pass: boolean;
  measured: boolean;
  metric?: string;
  value?: number | null;
  /** Index into the take's steps (absent on runs from older runners). */
  step?: number;
}

export interface Failure {
  step: number;
  kind: string;
  label: string;
  error: string;
}

export interface RunFinding {
  step: number;
  kind: string;
  text?: string;
  url?: string;
  status?: number;
  method?: string;
  resource?: string;
  count: number;
}

export interface Artifact {
  id: string;
  kind: "video" | "take" | "chapters" | "shot" | "poster" | "metrics" | (string & {});
  filename: string;
  mime_type: string;
  size: number;
}

export interface TimelineEntry {
  step: number;
  start_ms: number;
  end_ms: number;
  /** Waiting cut from the step's video, when the runner cut any. */
  wait_ms?: number;
}

/** A write request the runner saw during a run (S6 fills it). */
export interface Write {
  method: string;
  path: string;
  count: number;
}

export interface Run {
  id: string;
  workspace_id: string;
  batch_id: string;
  case_id: string;
  case_key: string;
  case_title: string;
  environment_id: string;
  position: number;
  status: RunStatus;
  checks: Check[] | null;
  failures: Failure[] | null;
  error: string;
  duration_ms: number;
  take?: unknown;
  report_md?: string;
  video_id: string;
  take_id: string;
  chapters_id: string;
  poster_id: string;
  shot_ids: string[] | null;
  trigger?: BatchTrigger;
  trigger_ref?: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error_cause?: string;
  artifacts?: Artifact[];
  metrics?: unknown;
  findings?: RunFinding[];
  /** "" while queued or running. */
  outcome: Outcome | "";
  outcome_cause: string;
  timeline: TimelineEntry[];
  writes: Write[];
}

export interface Batch {
  id: string;
  workspace_id: string;
  environment_id: string;
  trigger: BatchTrigger;
  trigger_ref: string;
  status: BatchStatus;
  total: number;
  passed: number;
  /** Runs with outcome fail only (an app-unavailable fail counts in not_run). */
  failed: number;
  blocked: number;
  errored: number;
  canceled: number;
  not_run: number;
  runner: string;
  error: string;
  error_cause?: string;
  created_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  base_url: string;
  source_branch: string;
  source_commit: string;
  sandbox_status: string;
  sandbox_phase: string;
  sandbox_error: string;
  sandbox_reason: string;
  sandbox_log?: string;
  safe_only: boolean;
  task_id: string;
  task_key: string;
  board_id: string;
  skipped_unsafe?: string[];
  runs?: Run[];
  collection_id: string;
  /** "" when the collection was deleted (Corridas: "colección borrada") or the batch has none. */
  collection_name: string;
  kind: SquareKind;
  /** null until the batch finished. */
  duration_ms: number | null;
  environment_label: string;
  environment_kind: EnvKind;
  environment_is_production: boolean;
}

/** An environment as GET /evidence/environments lists it, with the collections that target it. */
export interface Environment {
  id: string;
  workspace_id: string;
  kind: EnvKind;
  project_id: string;
  project_name: string;
  project_environment_id: string;
  name: string;
  display_name: string;
  base_url: string;
  is_production: boolean;
  allowed_hosts: string[] | null;
  secret_names: string[] | null;
  /** Derived from the first schedule collection targeting the env (read-only). */
  schedule: string;
  schedule_tz: string;
  /** Derived: some deploy collection targets the env (read-only). */
  on_deploy: boolean;
  schedule_project_id: string;
  schedule_tag: string;
  last_scheduled_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  deploy: { available: boolean; reason?: string; repo: string; environment: string } | null;
  sandbox: {
    environment_id: string;
    available: boolean;
    reason?: string;
    port: number;
    default_branch: string;
    init_script_url: string;
  } | null;
  last_batch?: Batch | null;
  can?: Record<string, Permission>;
  collections: Array<{ id: string; name: string; trigger: CollectionTrigger }>;
}

export interface EnvironmentsResponse {
  environments: Environment[];
}

// ---------------------------------------------------------------- projects

export interface ProjectEntry {
  id: string;
  name: string;
  tasks_with_tests: number;
  /** Cases in the library, archived ones left out (Biblioteca tab count, "Todos" chip). */
  library_cases: number;
  library_passing: number;
  task_cases: number;
  task_cases_with_video: number;
  blocked_runs: number;
  /** Por revisar tab count. */
  candidates_pending: number;
  /** Colecciones tab count (0 before the first seed). */
  collections: number;
  /** Projects sharing tasks with tests with this one, most first, at most 3. */
  shared: Array<{ project_id: string; name: string; tasks: number }>;
  attention: Notice[];
  score: number;
}

export interface ProjectsResponse {
  projects: ProjectEntry[];
  /** Non-zero only when cases or migrated collections have no project: the "Sin proyecto" card. */
  unassigned: { library_cases: number; collections: number };
}

// ---------------------------------------------------------------- Resumen

export interface EscapedBreak {
  case_key: string;
  environment: string;
  batch_id: string;
  collection_name: string;
  at: string;
}

export interface SummaryRow {
  collection_id: string;
  collection_name: string;
  environment: EnvRef;
  trigger: CollectionTrigger;
  schedule: string;
  schedule_tz: string;
  /** Last 14 batches of the (collection, env) pair, oldest first. */
  squares: Square[];
  last: Square | null;
}

export interface LibraryFailing {
  case_id: string;
  key: string;
  title: string;
  environment: EnvRef;
  outcome: Outcome;
  since: string;
  /** Last 10 runs of the case on that env. */
  history: RunSquare[];
  need_kind: string;
  need_label: string;
  action: "video" | "account" | "runs";
  /** Run id for `video`. */
  action_ref: string;
}

export interface LibrarySummary {
  pass_rate_30d: { passed: number; total: number };
  breaks: { stopped: number; escaped: number; escaped_last: EscapedBreak | null };
  critical: { covered: number; total: number; missing: NameRef[] };
  rows: SummaryRow[];
  failing: LibraryFailing[];
}

export interface TaskRound {
  round: number;
  pass: number;
  fail: number;
  blocked: number;
  waived: number;
  at: string;
  kind: SquareKind;
}

export interface TaskRoundsRow {
  task_id: string;
  board_id: string;
  task_key: string;
  title: string;
  stage: string;
  stage_label: string;
  terminal: boolean;
  rounds: TaskRound[];
  untested_cases: number;
}

export interface TaskFailing {
  test_case_id: string;
  key: string;
  title: string;
  task_id: string;
  board_id: string;
  task_key: string;
  outcome: "fail" | "blocked";
  since: string;
  need_kind: string;
  /** Last 10 verdicts, oldest first. */
  history: TaskVerdict[];
}

export interface TasksSummary {
  cases: number;
  passed_with_video: number;
  waived: number;
  rounds: { total: number; with_fail: number; tasks: number };
  blocked: { total: number; by_kind: Array<{ kind: string; count: number }> };
  runs: { total: number; with_video: number; tasks: number };
  rows: TaskRoundsRow[];
  failing: TaskFailing[];
}

export interface Summary {
  mode: "library" | "tasks";
  /** null in tasks mode. */
  library: LibrarySummary | null;
  tasks: TasksSummary;
  todo: Notice[];
}

// ---------------------------------------------------------------- Biblioteca

export interface LibraryCaseRow {
  id: string;
  key: string;
  title: string;
  /** Last outcome on the primary environment; null without runs. */
  outcome: Outcome | null;
  safe_for_prod: boolean;
  has_take: boolean;
  /** Last 10 runs on the primary environment. */
  history: RunSquare[];
  /** `runs_here` false draws the dotted mark. */
  envs: Array<{ environment_id: string; runs_here: boolean; outcome: Outcome | null }>;
  collection_ids: string[];
}

export interface LibraryFeature {
  id: string;
  name: string;
  critical: boolean;
  status: FeatureStatus;
  passing: number;
  total: number;
  cases: LibraryCaseRow[];
}

export interface LibraryResponse {
  /** null when the project has no environment yet. */
  primary_environment: EnvRef | null;
  environments: EnvRef[];
  counts: { all: number; failing: number; archived: number };
  features: LibraryFeature[];
  /** Cases without a feature ("Sin funcionalidad"). */
  no_feature: LibraryCaseRow[];
}

// ---------------------------------------------------------------- case page

export interface StepCheck {
  label: string;
  expected: string;
  observed: string;
  /** null when the step view has no run (take only). */
  pass: boolean | null;
  measured: boolean;
  metric: string;
  value: number | null;
}

export interface StepView {
  index: number;
  kind: string;
  label: string;
  /** null for runs from older runners and for take-only views. */
  start_ms: number | null;
  end_ms: number | null;
  wait_cut_ms: number;
  shot_artifact_ids: string[];
  /** false for steps after the first failure's step, and without a run. */
  ran: boolean;
  error: string;
  checks: StepCheck[];
}

export interface Finding {
  kind: string;
  text: string;
  url: string;
  status: number;
  count: number;
  /** Step indexes the finding was filed under. */
  steps: number[];
}

export interface CaseOrigin {
  task_id: string;
  board_id: string;
  task_key: string;
  test_case_key: string;
  approved_at: string;
  approved_by: string;
  candidate_id: string;
}

export interface ChangedDeploy {
  batch_id: string;
  trigger: BatchTrigger;
  trigger_ref: string;
  /** GitHub commit URL, "" when unknown. */
  url: string;
  at: string;
}

export interface Band {
  outcome: Outcome;
  code: BandCode;
  /** blocked: need_*; app_unavailable / runner_failed: cause; check_failed / step_failed: step, check. */
  args: { step?: number; check?: string; need_kind?: string; need_label?: string; cause?: string };
  since: string;
  last_pass: { run_id: string; at: string } | null;
  changed_since_pass: ChangedDeploy[];
  task_opened: { task_id: string; board_id: string; task_key: string } | null;
}

export interface SelectedBatch {
  id: string;
  collection_id: string;
  collection_name: string;
  trigger: BatchTrigger;
  trigger_ref: string;
  created_by: string;
  task_id: string;
  board_id: string;
}

export interface SelectedRun {
  environment_id: string;
  run: Run;
  batch: SelectedBatch;
  band: Band;
  steps: StepView[];
  findings: Finding[];
  video_id: string;
  poster_id: string;
  take_id: string;
  report_md: string;
}

export interface CaseEnvResults {
  environment: EnvRef;
  latest: CaseResult | null;
  /** Last 20 runs on that env. */
  history: RunSquare[];
}

export interface CasePage {
  case: Case;
  feature: { id: string; name: string; critical: boolean } | null;
  collections: NameRef[];
  runs_on: Array<{ environment: EnvRef; via: string[] }>;
  secrets_used: string[];
  origin: CaseOrigin | null;
  results: CaseEnvResults[];
  selected: SelectedRun | null;
  /** Take-only step view; set when `selected` is null. */
  steps?: StepView[];
}

export interface CasePatch {
  title?: string;
  description?: string;
  steps?: string;
  expected?: string;
  priority?: Priority;
  tags?: string[];
  project_id?: string;
  /** Person only. */
  safe_for_prod?: boolean;
  feature_id?: string;
  /** Creates the feature (active for a person, proposed for an API key). */
  new_feature_name?: string;
  /** Only library <-> archived and draft -> library. */
  state?: "library" | "archived";
}

export interface CaseFromTaskBody {
  task_id: string;
  /** Test case id or key. */
  case: string;
  project_id?: string;
  /** Skip the duplicate check (409 case_duplicate). */
  force?: boolean;
}

// ---------------------------------------------------------------- features

export interface Feature {
  id: string;
  project_id: string;
  name: string;
  critical: boolean;
  status: FeatureStatus;
  position: number;
  cases: number;
  passing: number;
}

export interface FeaturesResponse {
  features: Feature[];
}

export interface FeatureInput {
  name: string;
  critical?: boolean;
}

/** `status` and `critical` need a person. */
export interface FeaturePatch {
  name?: string;
  critical?: boolean;
  status?: "active";
  position?: number;
}

// ---------------------------------------------------------------- collections

export interface SchedulePreset {
  days: PresetDays;
  /** "HH:MM", 00:00-23:59. */
  time: string;
}

export interface Collection {
  id: string;
  /** "" only for migrated schedules with no project. */
  project_id: string;
  name: string;
  /** Send it back on save: optimistic lock. */
  version: number;
  position: number;
  mode: CollectionMode;
  trigger: CollectionTrigger;
  schedule: string;
  schedule_tz: string;
  /** null when the cron is not a preset: show the cron as text. */
  schedule_preset: SchedulePreset | null;
  environment_ids: string[];
  environments: EnvRef[];
  on_fail: OnFail;
  /** Pick mode members; [] for mode=all. */
  case_ids: string[];
  case_count: number;
  /** Cases that also run on production envs. */
  safe_count: number;
  /** Schedule only; null for deploy/manual and for a schedule with no environment. */
  next_run_at: string | null;
  /** Short repo names of the target envs ("con el próximo deploy de web-app"). */
  deploy_repos: string[];
  last: Array<{ environment: EnvRef; square: Square | null }>;
  /** Last 10 batches across its envs, oldest first. */
  squares: Square[];
  can: { edit: Permission; delete: Permission; run: Permission };
}

export interface CollectionsResponse {
  collections: Collection[];
  /** Envs a collection may target (the "dónde" menu). */
  environments: EnvRef[];
}

export interface CollectionCase {
  id: string;
  key: string;
  title: string;
  feature_id: string;
  feature_name: string;
  outcome: Outcome | null;
  safe_for_prod: boolean;
  state: CaseState;
}

export interface CollectionDetail extends Collection {
  /** For mode=all, every library case of the project; ordered by feature then key. */
  cases: CollectionCase[];
}

export interface CollectionInput {
  name: string;
  mode?: CollectionMode;
  trigger?: CollectionTrigger;
  /** Raw cron; or send `schedule_preset`. */
  schedule?: string;
  schedule_preset?: SchedulePreset;
  schedule_tz?: string;
  environment_ids?: string[];
  on_fail?: OnFail;
  /** Case ids or keys. On save it replaces the member list. */
  case_ids?: string[];
}

export type CollectionPatch = Partial<CollectionInput>;

export interface RunCollectionResponse {
  batches: Batch[];
  skipped: Array<{ environment: EnvRef; error: string; code: string }>;
}

export interface MembershipRequest {
  /** Case ids or keys. */
  case_ids: string[];
  add: string[];
  remove: string[];
}

export interface MembershipResponse {
  /** The touched collections. */
  collections: Collection[];
  /** Collection id -> case keys actually added. */
  added: Record<string, string[]>;
  removed: Record<string, string[]>;
  /** Added to a collection with a production env but not safe_for_prod. */
  prod_staging_only: Record<string, string[]>;
  /** The exact body to POST for Deshacer. */
  undo: MembershipRequest;
}

// ---------------------------------------------------------------- Corridas

export interface BatchListParams {
  project_id?: string;
  environment_id?: string;
  collection_id?: string;
  where?: BatchWhere;
  task_id?: string;
  trigger?: BatchTrigger;
  limit?: number;
}

export interface BatchesResponse {
  batches: Batch[];
  /** Ignore `where`, honour the other filters. */
  counts: Record<BatchWhere, number>;
}

// ---------------------------------------------------------------- accounts

export interface AccountRequest {
  label: string;
  kind: string;
  times: number;
  last_at: string;
  tasks: Array<{ id: string; key: string; board_id: string }>;
  secrets: string[];
  enabled: boolean;
  enabled_on: string[];
}

export interface AccountRequestsResponse {
  requests: AccountRequest[];
  credentials_url: string;
}

// ---------------------------------------------------------------- Por revisar

export interface CandidateRow {
  id: string;
  task_id: string;
  test_case_id: string;
  test_case_key: string;
  title: string;
  suggestion: CandidateSuggestion;
  merge_into: { id: string; key: string; title: string; collections: NameRef[] } | null;
  /** Primary candidate id on a secondary of an add_merged pair; "" otherwise. */
  pair_of: string;
  /** On a primary: the pair's candidate ids. */
  pair: string[] | null;
  pair_keys: string[] | null;
  main_result: MainResult;
  main_passed: number;
  main_total: number;
  main_runs: Array<{ run_id: string; outcome: Outcome; at: string }>;
  /** suggestion in add | merge | add_merged. */
  recommended: boolean;
  state: CandidateState;
  result_case: KeyRef | null;
  expires_at: string;
}

export interface CandidateGroup {
  task: { id: string; board_id: string; key: string; title: string; merged_at: string | null };
  candidates: CandidateRow[];
}

export interface CandidatesResponse {
  groups: CandidateGroup[];
  counts: { pending: number; recommended: number; tasks: number };
}

export interface CandidateReason {
  code: CandidateReasonCode;
  args: Record<string, string | number | string[]>;
}

export interface CandidateProposal {
  feature_id: string;
  feature_name: string;
  collection_ids: string[];
  prod_safe: boolean;
  prod_safe_reason: { code: ProdSafeCode; args: Record<string, string | number> };
}

export interface RecordingStats {
  steps: number;
  checks: number;
  recorded_at: string;
}

export interface CandidateDetail extends CandidateRow {
  reason: CandidateReason;
  proposal: CandidateProposal;
  similar: {
    case: { id: string; key: string; title: string };
    candidate: RecordingStats;
    library: RecordingStats;
  } | null;
}

export interface CandidateDetailResponse {
  candidate: CandidateDetail;
  /** Case page of the staging case; null for `blocked` (no recording). */
  page: CasePage | null;
  /** The test case's text, for listing grayed steps when `page` is null. */
  steps_text: { steps: string; expected: string; preconditions: string } | null;
}

export interface Decision {
  action: DecisionAction;
  feature_id?: string;
  new_feature_name?: string;
  collection_ids?: string[];
  prod_safe?: boolean;
  title?: string;
}

export interface DecisionResponse {
  candidate: CandidateRow;
  case: KeyRef | null;
  /** UI translates: approved {key}, merged {key}, discarded, … */
  message: { code: string; args: Record<string, string | number> };
  next_id: string | null;
  /** Checks of the secondary take that approve_merged could not place. */
  dropped_checks: string[];
}

export interface BulkResult {
  id: string;
  ok: boolean;
  action?: DecisionAction;
  case?: KeyRef | null;
  /** Catalog key when !ok. */
  code?: string;
  error?: string;
}

export interface BulkDecisionResponse {
  results: BulkResult[];
  summary: { added: number; merged: number; discarded: number; skipped: number };
}

export interface UndoResponse {
  results: BulkResult[];
}

// ---------------------------------------------------------------- task tab

export interface TaskLibraryLink {
  candidate_id: string;
  candidate_state: CandidateState | "";
  suggestion: CandidateSuggestion | "";
  library_case: KeyRef | null;
}

export interface TaskLibraryLinks {
  /** Key = task test case id. */
  links: Record<string, TaskLibraryLink>;
}

// ---------------------------------------------------------------- wrappers

const enc = encodeURIComponent;

/** `{project}` path segment: a project id, or "none" for cases/collections without a project. */
function projectPath(projectId: string): string {
  return `/evidence/projects/${enc(projectId || "none")}`;
}

function query(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

export function getProjects(): Promise<ProjectsResponse> {
  return api.get<ProjectsResponse>("/evidence/projects");
}

export function getSummary(projectId: string): Promise<Summary> {
  return api.get<Summary>(`${projectPath(projectId)}/summary`);
}

export function getLibrary(
  projectId: string,
  filter: LibraryFilter = "all",
  q = "",
): Promise<LibraryResponse> {
  return api.get<LibraryResponse>(
    `${projectPath(projectId)}/library${query({ filter: filter === "all" ? undefined : filter, q: q.trim() })}`,
  );
}

// Every state a case page opens (a retired case is gone).
const CASE_PAGE_STATES = "library,candidate,draft,archived";

/** The case list searches by substring: EV-1 also finds EV-10, which is not EV-1. */
export function caseKeyListed(cases: ReadonlyArray<{ key: string }> | null, key: string): boolean {
  return (cases ?? []).some((c) => c.key === key);
}

/**
 * Whether a library key names a case in any project, asked before the case page so a key that
 * exists nowhere logs no failed request (the list answers 200 either way). A list that fails says
 * "maybe" (true) and the case page decides.
 */
export async function caseListed(key: string): Promise<boolean> {
  try {
    const res = await api.get<{ cases: Array<{ key: string }> | null } | null>(
      `/evidence/cases${query({ q: key, state: CASE_PAGE_STATES })}`,
    );
    return caseKeyListed(res?.cases ?? null, key);
  } catch {
    return true;
  }
}

/** `ref` = case id or key; works for library, archived, candidate and draft cases. */
export function getCasePage(ref: string, envId?: string, runId?: string): Promise<CasePage> {
  return api.get<CasePage>(
    `/evidence/cases/${enc(ref)}/page${query({ environment_id: envId, run_id: runId })}`,
  );
}

export function patchCase(ref: string, patch: CasePatch): Promise<Case> {
  return api.patch<Case>(`/evidence/cases/${enc(ref)}`, patch);
}

export function caseFromTask(body: CaseFromTaskBody): Promise<Case> {
  return api.post<Case>("/evidence/cases/from-task", body);
}

/** Correr ahora: one batch of the given cases on one environment. */
export function runCases(environmentId: string, caseIds: string[]): Promise<Batch> {
  return api.post<Batch>("/evidence/runs", { environment_id: environmentId, case_ids: caseIds });
}

export function getBatch(id: string): Promise<Batch> {
  return api.get<Batch>(`/evidence/batches/${enc(id)}`);
}

export function listBatches(params: BatchListParams = {}): Promise<BatchesResponse> {
  return api.get<BatchesResponse>(
    `/evidence/batches${query({
      project_id: params.project_id,
      environment_id: params.environment_id,
      collection_id: params.collection_id,
      where: params.where === "all" ? undefined : params.where,
      task_id: params.task_id,
      trigger: params.trigger,
      limit: params.limit,
    })}`,
  );
}

export function listEnvironments(projectId?: string): Promise<EnvironmentsResponse> {
  return api.get<EnvironmentsResponse>(`/evidence/environments${query({ project_id: projectId })}`);
}

export function getAccountRequests(projectId: string): Promise<AccountRequestsResponse> {
  return api.get<AccountRequestsResponse>(`${projectPath(projectId)}/account-requests`);
}

// Features

export function listFeatures(projectId: string): Promise<FeaturesResponse> {
  return api.get<FeaturesResponse>(`${projectPath(projectId)}/features`);
}

export function createFeature(projectId: string, body: FeatureInput): Promise<Feature> {
  return api.post<Feature>(`${projectPath(projectId)}/features`, body);
}

export function updateFeature(id: string, patch: FeaturePatch): Promise<Feature> {
  return api.patch<Feature>(`/evidence/features/${enc(id)}`, patch);
}

export async function deleteFeature(id: string): Promise<void> {
  await api.del(`/evidence/features/${enc(id)}`);
}

// Collections

/** Seeds the two default collections on the project's first call; `tz` is used only by that seed. */
export function listCollections(projectId: string, tz: string): Promise<CollectionsResponse> {
  return api.get<CollectionsResponse>(`${projectPath(projectId)}/collections${query({ tz })}`);
}

export function getCollection(id: string): Promise<CollectionDetail> {
  return api.get<CollectionDetail>(`/evidence/collections/${enc(id)}`);
}

export function createCollection(projectId: string, body: CollectionInput): Promise<Collection> {
  return api.post<Collection>(`${projectPath(projectId)}/collections`, body);
}

/** 409 `ERR.collectionChanged` when `version` is stale: reload and keep the draft. */
export function saveCollection(
  id: string,
  version: number,
  patch: CollectionPatch,
): Promise<Collection> {
  return api.patch<Collection>(`/evidence/collections/${enc(id)}`, { ...patch, version });
}

/** Person only. */
export async function deleteCollection(id: string): Promise<void> {
  await api.del(`/evidence/collections/${enc(id)}`);
}

/** Without `envIds`, every environment of the collection. 412 when every env was skipped. */
export function runCollection(id: string, envIds?: string[]): Promise<RunCollectionResponse> {
  return api.post<RunCollectionResponse>(
    `/evidence/collections/${enc(id)}/run`,
    envIds ? { environment_ids: envIds } : {},
  );
}

/** Applied at once; POST `res.undo` back for Deshacer. */
export function setMembership(body: MembershipRequest): Promise<MembershipResponse> {
  return api.post<MembershipResponse>("/evidence/collections/membership", body);
}

// Candidates

/** `decided` lists the ones decided after `since` (server default: 24 h ago). */
export function listCandidates(
  projectId: string,
  state: CandidateListState = "pending",
  since?: string,
): Promise<CandidatesResponse> {
  return api.get<CandidatesResponse>(
    `${projectPath(projectId)}/candidates${query({ state, since: state === "decided" ? since : undefined })}`,
  );
}

export function getCandidate(id: string): Promise<CandidateDetailResponse> {
  return api.get<CandidateDetailResponse>(`/evidence/candidates/${enc(id)}`);
}

/** Person only. */
export function decideCandidate(id: string, body: Decision): Promise<DecisionResponse> {
  return api.post<DecisionResponse>(`/evidence/candidates/${enc(id)}/decide`, body);
}

/** Person only. `approve` gives each candidate the approving action of its suggestion. */
export function decideCandidates(ids: string[], action: BulkAction): Promise<BulkDecisionResponse> {
  return api.post<BulkDecisionResponse>("/evidence/candidates/decide", { ids, action });
}

/** Person only. 409 per id (`ERR.candidateUndoStale`) after 24 h or a new take/run. */
export function undoCandidates(ids: string[]): Promise<UndoResponse> {
  return api.post<UndoResponse>("/evidence/candidates/undo", { ids });
}

// Task tab

export function getTaskLibraryLinks(taskId: string): Promise<TaskLibraryLinks> {
  return api.get<TaskLibraryLinks>(`/evidence/tasks/${enc(taskId)}/library`);
}

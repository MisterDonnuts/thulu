import { api } from "../api";
import { apiBase } from "../auth";
import type {
  CollectionMode,
  CollectionTrigger,
  EnvRef,
  Check,
  Failure,
  SchedulePreset,
  Write,
} from "../tests-api";

import type { Box } from "./drive-feed";
import type { Executor } from "./crew";

const enc = encodeURIComponent;

export interface NewCaseBody {
  project_id: string;
  environment_id: string;
  what: string;
  account: { label: string; secrets: string[] } | null;
  from?: { task_id: string; test_case_id: string };
  feature_id?: string;
  agent?: string;
  executor?: Executor;
}

export interface NewCaseCreated {
  recording: { id: string; chat_id: string; status: string; mode: string; environment_id: string };
  case: { id: string; key: string };
  agent: { type: string; name: string };
}

export interface OpenRecording {
  id: string;
  chat_id: string;
  case: { id: string; key: string; title: string };
  environment: EnvRef | null;
  account_label: string;
  created_at: string;
}

export type ReplayStatus = "queued" | "running" | "done" | "canceled" | "error";

export interface ReplayRun {
  id: string;
  status: string;
  outcome: string;
  duration_ms: number;
  checks: Check[] | null;
  failures: Failure[] | null;
  writes: Write[] | null;
  video_id: string;
  poster_id: string;
  finished_at: string | null;
}

export interface Replay {
  batch_id: string;
  status: ReplayStatus;
  run: ReplayRun | null;
  current: boolean;
}

export interface ProposedCollection {
  id: string;
  name: string;
  mode: CollectionMode;
  trigger: CollectionTrigger;
  schedule: string;
  schedule_tz: string;
  schedule_preset: SchedulePreset | null;
  next_run_at: string | null;
  environments: EnvRef[] | null;
  checked: boolean;
  locked: boolean;
}

export interface Proposal {
  feature: { id: string; name: string } | null;
  safe_for_prod: boolean;
  safe_reason: { code: string; args: Record<string, unknown> };
  production_envs: EnvRef[] | null;
  other_envs: EnvRef[] | null;
  collections: ProposedCollection[] | null;
}

export type CanSaveCode =
  "ok" | "replay_pending" | "replay_failed" | "replay_stale" | "not_open" | "not_draft";

export interface RecordingView {
  recording: {
    id: string;
    status: string;
    mode: string;
    chat_id: string;
    environment: EnvRef | null;
    account_label: string;
    executor?: Executor;
    what?: string;
    tester?: string;
    created_by: string;
    created_at: string;
  };
  case: {
    id: string;
    key: string;
    title: string;
    state: string;
    has_take: boolean;
    take_updated_at: string | null;
    source_test_case_id: string;
  };
  replay: Replay | null;
  proposal: Proposal | null;
  can_save: { allowed: boolean; code: CanSaveCode };
}

export interface SaveBody {
  feature_id: string;
  new_feature_name: string;
  safe_for_prod: boolean;
  collection_ids: string[];
  title?: string;
}

export interface SavedRun {
  collection_id: string;
  name: string;
  trigger: CollectionTrigger;
  next_run_at: string | null;
  environments: EnvRef[] | null;
}

export interface SaveResult {
  case: { id: string; key: string; title: string };
  runs: SavedRun[] | null;
  warnings: Array<{ code: string; message: string }> | null;
}

export function startNewCase(body: NewCaseBody): Promise<NewCaseCreated> {
  return api.post<NewCaseCreated>("/evidence/recordings", body);
}

export function listOpenRecordings(
  projectId: string,
): Promise<{ recordings: OpenRecording[] | null }> {
  return api.get(`/evidence/recordings?project_id=${enc(projectId)}&status=open`);
}

export function getRecording(id: string): Promise<RecordingView> {
  return api.get<RecordingView>(`/evidence/recordings/${enc(id)}`);
}

export function saveRecording(id: string, body: SaveBody): Promise<SaveResult> {
  return api.post<SaveResult>(`/evidence/recordings/${enc(id)}/save`, body);
}

export function discardRecording(id: string): Promise<unknown> {
  return api.del(`/evidence/recordings/${enc(id)}`);
}

export function pauseTurn(chatId: string): Promise<{ canceled?: boolean } | null> {
  return api.post(`/chats/${enc(chatId)}/turn/cancel`, {});
}

export function resumeTurn(chatId: string, text: string): Promise<unknown> {
  return api.post(`/chats/${enc(chatId)}/messages`, { text, mode: "queue" });
}

export function liveURL(chatId: string): string {
  return `${apiBase()}/chats/${enc(chatId)}/browser/live`;
}

export function replayLiveURL(batchId: string): string {
  return `${apiBase()}/evidence/batches/${enc(batchId)}/live`;
}

export function switchExecutor(
  recordingId: string,
  executor: Executor,
): Promise<{ executor: Executor; clicks: string }> {
  return api.put(`/evidence/recordings/${enc(recordingId)}/executor`, executor);
}

export function answerBrowser(
  chatId: string,
  answer: { pick?: string; hint?: string },
): Promise<unknown> {
  return api.post(`/chats/${enc(chatId)}/browser/answer`, answer);
}

export interface PointedElement {
  name: string;
  role: string;
  within?: string;
  box: Box;
}

export function pointBrowser(
  chatId: string,
  at: { x: number; y: number },
): Promise<{ element: PointedElement | null }> {
  return api.post(`/chats/${enc(chatId)}/browser/point`, at);
}

export function artifactURL(id: string): string {
  return `${apiBase()}/evidence/artifacts/${enc(id)}`;
}

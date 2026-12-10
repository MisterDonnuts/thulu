// Stage behavior belongs to the board: read flags by (board, stage), never by stage id alone.

import type { RequiredApproval } from "./required-approvals";
import { tagHTML, type TagOptions } from "./ui/tag";

export interface Stage {
  id: string;
  label: string;
  color: string;
  position: number;
  auto_advance: boolean;
  blocked_by_flags: boolean;
  initial: boolean;
  terminal: boolean;
  ingest_flags: boolean;
  push_branch: boolean;
  open_pr: boolean;
  wip_group: string;
  virtual: boolean;
  required_approvals?: RequiredApproval[] | null;
  on_changes_requested?: string;
  changes_kick_back_to?: string;
  agent_verdict?: boolean;
  lock_tests?: boolean;
  skip_unless?: string[] | null;
  // Tasks may not skip this column (internal/types StageInfo.NoSkip).
  no_skip?: boolean;
  // A control column: before the task leaves the last one, each must have seen its code.
  recheck?: boolean;
  // "core" gives the column's agent the short brief; "" the full one.
  brief_view?: string;
  // Production lines a quick round sent back from here may change; 0 is the daemon's 80.
  return_max_lines?: number;
  release_resources?: boolean;
  merge_target?: boolean;
  pr_draft?: boolean;
  pr_ready?: boolean;
  // Per board: every new task gets it unless its project or its type names another.
  default_agent?: string;
}

export interface Board {
  id: string;
  label: string;
  description?: string;
  position: number;
  default?: boolean;
  workspace_id?: string;
  stage_count?: number;
  task_count?: number;
  open_count?: number;
  // Send-backs a task gets before it blocks for a person; 0 or absent is no cap.
  max_kick_backs?: number;
  // The Workshop flow the board came from; edited once its columns or types changed since.
  flow?: { name: string; revision: number; edited?: boolean };
}

export interface BoardsResponse {
  boards: Board[];
  default: string;
}

export interface TaskType {
  id: string;
  label: string;
  icon?: string;
  color?: string;
  position: number;
  default?: boolean;
  skips: string[];
  // Per column, the agent tasks of this type run instead of the column's; "" is none.
  agents?: Record<string, string> | null;
  task_count?: number;
}

export function taskTypeOf(types: TaskType[], typeID: string | undefined): TaskType | undefined {
  return typeID ? types.find((t) => t.id === typeID) : undefined;
}

// Untyped and unknown types walk the whole board, matching the backend's fallback.
export function typeAllowsStage(
  types: TaskType[],
  typeID: string | undefined,
  stageID: string,
): boolean {
  const t = taskTypeOf(types, typeID);
  return !t?.skips.includes(stageID);
}

export function stageIndex(stages: Stage[]): Map<string, Stage> {
  return new Map(stages.map((s) => [s.id, s]));
}

export function isTerminal(idx: Map<string, Stage>, stageID: string): boolean {
  return idx.get(stageID)?.terminal ?? false;
}

export function boardStageKey(boardID: string, stageID: string): string {
  return `${boardID || "default"}/${stageID}`;
}

export function crossBoardIndex(boards: Record<string, Stage[]>): Map<string, Stage> {
  const idx = new Map<string, Stage>();
  for (const [boardID, stages] of Object.entries(boards)) {
    for (const s of stages) idx.set(boardStageKey(boardID, s.id), s);
  }
  return idx;
}

export function stageOf(
  idx: Map<string, Stage>,
  boardID: string,
  stageID: string,
): Stage | undefined {
  return idx.get(boardStageKey(boardID, stageID));
}

export type StagePillOptions = Pick<
  TagOptions,
  "size" | "button" | "pressed" | "href" | "title" | "id" | "cls" | "attrs"
>;

export function stagePillHTML(
  stageID: string,
  stage: Pick<Stage, "label" | "color"> | null | undefined,
  opts: StagePillOptions = {},
): string {
  const label = stage?.label ?? "";
  return tagHTML(label === "" ? stageID : label, { ...opts, color: stage?.color, dot: true });
}

// Whether moving a task from one column to another goes back on its board, as the daemon reads it
// (a person must give a reason then). A column the board does not know, or a virtual one, is never
// back.
export function movesBack(stages: readonly Stage[], from: string, to: string): boolean {
  const f = stages.find((s) => s.id === from);
  const t = stages.find((s) => s.id === to);
  return Boolean(f && t && !f.virtual && !t.virtual && t.position < f.position);
}

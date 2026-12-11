// export `tab: TabDef`; views live in ./views/<id>.ts and export `view: ViewDef`. The shell finds

import type { ProjectEntry } from "../tests-api";
import type { ToastLink } from "../ui/toast";
import type { CollectionsStore } from "./collections-store";
import type { RouteChange, TabId, TestsRoute } from "./router";

export interface Handoff {
  newCollection?: { caseIds: string[] };
  reviewCandidate?: string;
}

export type ToastKind = "ok" | "err" | "warn" | "info";

export interface TestsCtx {
  signal: AbortSignal;
  project: ProjectEntry | null;
  projectId: string;
  route: TestsRoute;
  canWrite: boolean;
  canAdmin: boolean;
  isPerson: boolean;
  tz: string;
  go(r: RouteChange, o?: { replace?: boolean; handoff?: Handoff }): void;
  takeHandoff<K extends keyof Handoff>(k: K): Handoff[K] | undefined;
  setTabCount(tab: TabId, n: number | null): void;
  refreshCounts?(): void;
  toast(msg: string, kind?: ToastKind, link?: ToastLink): void;
  undoToast(msg: string, undo: () => Promise<void>, dismiss?: AbortSignal): void;
  collections: CollectionsStore;
  confirmLeave(): Promise<boolean>;
}

export interface Mounted {
  destroy(): void;
  onRoute?(r: TestsRoute): void;
  onKey?(e: KeyboardEvent): boolean;
  onEscape?(): boolean;
  isDirty?(): boolean;
  refresh?(): void;
}

export interface TabDef {
  id: TabId;
  mount(host: HTMLElement, ctx: TestsCtx): Mounted;
}

export interface ViewDef {
  id: "case" | "new";
  wide?: boolean;
  mount(host: HTMLElement, ctx: TestsCtx): Mounted;
}

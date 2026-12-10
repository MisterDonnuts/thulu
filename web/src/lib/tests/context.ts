// What the Pruebas shell hands every tab and view it mounts. Tabs live in ./tabs/<id>.ts and
// export `tab: TabDef`; views live in ./views/<id>.ts and export `view: ViewDef`. The shell finds
// them with import.meta.glob, so adding one needs no edit elsewhere.

import type { ProjectEntry } from "../tests-api";
import type { ToastLink } from "../ui/toast";
import type { CollectionsStore } from "./collections-store";
import type { RouteChange, TabId, TestsRoute } from "./router";

export interface Handoff {
  newCollection?: { caseIds: string[] }; // library bar / case page → Colecciones
  reviewCandidate?: string; // Resumen "Para hacer" → Por revisar
}

export type ToastKind = "ok" | "err" | "warn" | "info";

export interface TestsCtx {
  signal: AbortSignal; // aborts when the tab/view unmounts or the page swaps
  project: ProjectEntry | null; // null for project=none; its name is tests.shell.no_project
  projectId: string; // id or "none"
  route: TestsRoute;
  canWrite: boolean; // roleWithin("developer", me.role)
  canAdmin: boolean;
  isPerson: boolean; // a signed-in person: decide candidates, delete a collection, safe flag
  tz: string; // the browser's time zone
  // A plain-object `params` is fine: go({ tab: "runs", params: { collection_id: id } }).
  go(r: RouteChange, o?: { replace?: boolean; handoff?: Handoff }): void;
  takeHandoff<K extends keyof Handoff>(k: K): Handoff[K] | undefined;
  setTabCount(tab: TabId, n: number | null): void; // null hides the count
  refreshCounts?(): void; // read the project's counts again (a candidate entered the library)
  toast(msg: string, kind?: ToastKind, link?: ToastLink): void; // a link: "Ver corridas"
  // 6 s, "Deshacer"; a failed undo → err toast; dismiss closes it early (undone elsewhere).
  undoToast(msg: string, undo: () => Promise<void>, dismiss?: AbortSignal): void;
  collections: CollectionsStore;
  confirmLeave(): Promise<boolean>; // asks when the mounted module is dirty
}

export interface Mounted {
  destroy(): void;
  onRoute?(r: TestsRoute): void; // same tab, params changed (q, filter, candidate, open)
  onKey?(e: KeyboardEvent): boolean; // called by the shell's initKeyboard onKey; true = handled
  onEscape?(): boolean; // part of the shell's Esc cascade
  isDirty?(): boolean; // unsaved draft: the shell asks before leaving
  refresh?(): void; // visibilitychange → visible, after 30 s away
}

export interface TabDef {
  id: TabId;
  mount(host: HTMLElement, ctx: TestsCtx): Mounted;
}

export interface ViewDef {
  id: "case" | "new";
  wide?: boolean; // the shell sets --page-max: none on #tp-main
  mount(host: HTMLElement, ctx: TestsCtx): Mounted;
}

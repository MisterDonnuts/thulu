import { t } from "../i18n";
import { historyActor } from "./history";
import { stepListHTML, type StepItem } from "./ui";

export interface TitleParts {
  key: string;
  rest: string;
}

const KEY = /^([A-Z][A-Z0-9]*-\d+)\s*[:–—-]\s*(\S[\s\S]*)$/;

export function splitTitleKey(title: string): TitleParts {
  const m = (title || "").trim().match(KEY);
  return m ? { key: m[1], rest: m[2].trim() } : { key: "", rest: (title || "").trim() };
}

export function joinTitleKey(key: string, rest: string): string {
  return key ? `${key}: ${rest}` : rest;
}

export interface PathStage {
  id: string;
  label: string;
  initial?: boolean;
  terminal?: boolean;
  skip?: { reason: string; by: string } | null;
}

export interface PathOptions {
  stages: readonly PathStage[];
  current: string;
  agents?: Record<string, string>;
  running?: boolean;
  locks?: ReadonlyArray<{ stage?: string; label?: string; key?: string }>;
}

export interface PathStep {
  id: string;
  label: string;
  state: "done" | "now" | "todo";
  lock: string;
  skipped: string;
}

export function pathSteps(o: PathOptions): PathStep[] {
  const list = o.stages.filter((s) => (!s.initial && !s.terminal) || s.id === o.current);
  const at = list.findIndex((s) => s.id === o.current);
  return list.map((s, i) => {
    const lock =
      at >= 0 && i >= at
        ? (o.locks ?? [])
            .filter((l) => l.stage === s.id)
            .map((l) => (l.label ?? "").trim() || (l.key ?? "").trim())
            .filter(Boolean)
            .join(", ")
        : "";
    const state = at < 0 || i > at ? "todo" : i < at ? "done" : "now";
    const label = s.label || s.id;
    const skipped =
      s.skip && state !== "now"
        ? t("tasks.drawer.header.path_skipped", {
            stage: label,
            reason: s.skip.reason,
            by: historyActor(s.skip.by),
          })
        : "";
    return { id: s.id, label, state, lock, skipped };
  });
}

export function stagePathHTML(o: PathOptions): string {
  const steps = pathSteps(o).map((s): StepItem => {
    const agent = o.agents?.[s.id] ?? "";
    const lock = s.lock ? t("tasks.drawer.header.path_lock", { label: s.lock }) : undefined;
    if (s.state === "now")
      return {
        title: s.label,
        state: o.running ? "now" : "paused",
        lock,
        pick: {
          label: t("tasks.drawer.header.stage_label", { stage: s.label }),
          attrs: {
            id: "dr-stage",
            "aria-haspopup": "true",
            title: t("tasks.drawer.header.stage_key"),
          },
        },
      };
    return {
      title: s.label,
      state: s.skipped ? "skipped" : s.state === "done" ? "done" : "pending",
      lock,
      attrs: {
        title:
          s.skipped ||
          (agent ? t("tasks.drawer.header.path_step", { stage: s.label, agent }) : s.label),
      },
    };
  });
  return stepListHTML(steps, {
    track: true,
    attrs: { "aria-label": t("tasks.drawer.header.path_label") },
  });
}

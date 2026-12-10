// The case as the agent films it, rebuilt from the live view's events. Pure: the panel renders
// whatever reduce() returns.

import type { CasePage } from "../tests-api";

export interface LiveStep {
  index: number; // 1-based position in the take; checks share the numbering
  label: string;
  kind: string;
  dropped: boolean;
}

export interface LiveCheck {
  index: number;
  step: number | null; // the step it follows
  label: string;
  pass: boolean | null; // null: a step view without a run
}

export interface CaseModel {
  title: string;
  steps: LiveStep[];
  checks: LiveCheck[];
  doing: { index: number; label: string; kind: string } | null; // a step on camera that has not landed yet
  filming: boolean;
}

export const emptyModel = (): CaseModel => ({
  title: "",
  steps: [],
  checks: [],
  doing: null,
  filming: false,
});

interface RawStep {
  index?: number;
  label?: string;
  kind?: string;
  dropped?: boolean;
}

interface RawCheck {
  index?: number;
  step?: number | null;
  label?: string;
  pass?: boolean;
}

interface RawTake {
  title?: string;
  steps?: RawStep[];
  checks?: RawCheck[];
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function stepOf(s: RawStep): LiveStep {
  return {
    index: num(s.index),
    label: str(s.label),
    kind: str(s.kind),
    dropped: s.dropped === true,
  };
}

function checkOf(c: RawCheck): LiveCheck {
  const step = typeof c.step === "number" ? c.step : null;
  return { index: num(c.index), step, label: str(c.label), pass: c.pass === true };
}

function upsert<T extends { index: number }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.index === item.index);
  if (i < 0) return [...list, item].sort((a, b) => a.index - b.index);
  const out = list.slice();
  out[i] = item;
  return out;
}

function landed(m: CaseModel, index: number): CaseModel["doing"] {
  return m.doing?.index === index ? null : m.doing;
}

// One live-view event in, the next model out. Unknown events return the model unchanged.
export function reduce(m: CaseModel, event: string, data: unknown): CaseModel {
  const d = (data ?? {}) as Record<string, unknown>;
  switch (event) {
    case "snapshot": {
      const take = d.take as RawTake | null | undefined;
      if (!take) return { ...m, doing: null, filming: false };
      return {
        title: str(take.title),
        steps: (take.steps ?? []).map(stepOf).sort((a, b) => a.index - b.index),
        checks: (take.checks ?? []).map(checkOf).sort((a, b) => a.index - b.index),
        doing: null,
        filming: true,
      };
    }
    case "take": {
      const state = str(d.state);
      if (state === "started") return { ...emptyModel(), title: str(d.title), filming: true };
      if (state === "discarded") return emptyModel();
      if (state === "finished")
        return { ...m, title: str(d.title) || m.title, doing: null, filming: false };
      return m;
    }
    case "step_start":
      if (d.in_take !== true) return m;
      return { ...m, doing: { index: num(d.index), label: str(d.label), kind: str(d.kind) } };
    case "step_failed":
      return { ...m, doing: landed(m, num(d.index)) };
    case "step": {
      const s = stepOf(d);
      return { ...m, steps: upsert(m.steps, s), doing: landed(m, s.index) };
    }
    case "check": {
      const c = checkOf(d);
      return { ...m, checks: upsert(m.checks, c), doing: landed(m, c.index) };
    }
    case "step_dropped": {
      const index = num(d.index);
      return { ...m, steps: m.steps.map((s) => (s.index === index ? { ...s, dropped: true } : s)) };
    }
    default:
      return m;
  }
}

// The checks filmed right after a step.
export function checksOf(m: CaseModel, stepIndex: number): LiveCheck[] {
  return m.checks.filter((c) => c.step === stepIndex);
}

// The saved take, read back from the case page: its steps and checks in the same shape. A step
// view numbers steps 0-based; the live view numbers the take's entries 1-based.
export function modelFromPage(page: CasePage): CaseModel {
  const views = page.selected?.steps ?? page.steps ?? [];
  const steps: LiveStep[] = [];
  const checks: LiveCheck[] = [];
  for (const v of views) {
    const index = v.index + 1;
    steps.push({ index, label: v.label, kind: v.kind, dropped: false });
    for (const c of v.checks) {
      checks.push({ index: checks.length + 1, step: index, label: c.label, pass: c.pass });
    }
  }
  return { title: page.case.title, steps, checks, doing: null, filming: false };
}

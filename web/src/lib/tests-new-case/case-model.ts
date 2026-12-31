import type { CasePage } from "../tests-api";

export interface LiveStep {
  index: number;
  label: string;
  kind: string;
  dropped: boolean;
  shot?: string;
  at?: number[];
  failed?: boolean;
  notRun?: boolean;
}

export interface LiveCheck {
  index: number;
  step: number | null;
  label: string;
  pass: boolean | null;
  at?: number;
  notRun?: boolean;
}

export interface CaseModel {
  title: string;
  steps: LiveStep[];
  checks: LiveCheck[];
  doing: { index: number; label: string; kind: string } | null;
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

export function checksOf(m: CaseModel, stepIndex: number): LiveCheck[] {
  return m.checks.filter((c) => c.step === stepIndex);
}

export interface Entry {
  key: string;
  kind: "step" | "check";
  n: number;
  index: number;
  label: string;
  dropped: boolean;
  bad: boolean;
  doing: boolean;
  shot?: string;
  at: number[];
  notRun: boolean;
}

const CHECK_KINDS = new Set(["verify", "a11y"]);

export function entriesOf(m: CaseModel): Entry[] {
  const out: Entry[] = [];
  const check = (c: LiveCheck): Entry => ({
    key: `c${c.index}`,
    kind: "check",
    n: 0,
    index: c.index,
    label: c.label,
    dropped: false,
    bad: c.pass === false,
    doing: false,
    at: c.at === undefined ? [] : [c.at],
    notRun: c.notRun === true,
  });
  const known = new Set(m.steps.map((s) => s.index));
  out.push(...m.checks.filter((c) => c.step === null && !m.steps.length).map(check));
  let n = 0;
  for (const s of m.steps) {
    out.push({
      key: `s${s.index}`,
      kind: "step",
      n: s.dropped ? 0 : ++n,
      index: s.index,
      label: s.label,
      dropped: s.dropped,
      bad: s.failed === true,
      doing: false,
      shot: s.shot,
      at: s.at ?? [],
      notRun: s.notRun === true,
    });
    out.push(...checksOf(m, s.index).map((c) => ({ ...check(c), shot: s.shot })));
  }
  if (m.steps.length)
    out.push(...m.checks.filter((c) => c.step === null || !known.has(c.step)).map(check));
  const d = m.doing;
  if (d) {
    const kind = CHECK_KINDS.has(d.kind) ? "check" : "step";
    const landed =
      kind === "check" ? m.checks.some((c) => c.index === d.index) : known.has(d.index);
    if (!landed)
      out.push({
        key: "now",
        kind,
        n: kind === "step" ? n + 1 : 0,
        index: d.index,
        label: d.label,
        dropped: false,
        bad: false,
        doing: true,
        at: [],
        notRun: false,
      });
  }
  return out;
}

export function modelFromPage(page: CasePage): CaseModel {
  const views = page.selected?.steps ?? page.steps ?? [];
  const ran = !!page.selected;
  const steps: LiveStep[] = [];
  const checks: LiveCheck[] = [];
  for (const v of views) {
    const index = v.index + 1;
    steps.push({
      index,
      label: v.label,
      kind: v.kind,
      dropped: false,
      shot: v.shot_artifact_ids.at(-1),
      at: v.take_steps ?? [],
      failed: ran && !!v.error,
      notRun: ran && !v.ran,
    });
    for (const c of v.checks) {
      checks.push({
        index: checks.length + 1,
        step: index,
        label: c.label,
        pass: c.pass,
        at: c.take_step,
        notRun: ran && c.pass === null,
      });
    }
  }
  return { title: page.case.title, steps, checks, doing: null, filming: false };
}

import { t } from "../i18n.js";
import { getLibraryCase } from "../lib/octopus.js";
import { autoLabel } from "./director.js";
import { sharedLibrary } from "./flows.js";
import { compileSteps } from "./library.js";
import { pathMatches, pathOf } from "./page-path.js";
import { stepSchema } from "./schema.js";
import { typedText } from "./tools.js";

export const MAX_RETOUCHES = 3;
const CHECKS = new Set(["verify", "a11y"]);
const PAGE_LINES = 40;
const LEFT_LINES = 15;

const SESSION = { type: "string", description: t("params.session_id") };

export const REPLAY_TOOLS = [
  {
    name: "evidence_replay",
    description: t("tools.evidence_replay.description"),
    inputSchema: {
      type: "object",
      properties: {
        session_id: SESSION,
        case: { type: "string", description: t("tools.evidence_replay.params.case") },
        from: { type: "integer", minimum: 1, description: t("tools.evidence_replay.params.from") },
        until: { type: "string", description: t("tools.evidence_replay.params.until") },
        as_case: { type: "string", description: t("tools.evidence_replay.params.as_case") },
        task_id: { type: "string", description: t("tools.evidence_flows.params.task_id") },
      },
      required: ["session_id", "case"],
    },
  },
];

export function relative(step, base) {
  if (step.kind !== "goto" || !base) return step;
  try {
    const u = new URL(step.url, base);
    if (u.origin === new URL(base).origin) return { ...step, url: `${u.pathname}${u.search}${u.hash}` };
  } catch {}
  return step;
}

export function asCase(step, caseKey) {
  return caseKey && step.kind === "verify" ? { ...step, case: caseKey } : step;
}

export function stepsToPlay(take, from, key) {
  const all = Array.isArray(take?.steps) ? take.steps : [];
  if (!all.length) throw new Error(t("errors.replay_no_take", { case: key }));
  if (!Number.isInteger(from) || from < 1 || from > all.length) {
    throw new Error(t("errors.replay_from_out_of_range", { case: key, from, count: all.length }));
  }
  return all.slice(from - 1).map((step, i) => ({ n: from + i, step: relative(step, take.base_url) }));
}

export async function playUntilFailure(planned, io, { until = "" } = {}) {
  const target = /^https?:/.test(until) ? pathOf(until) : until;
  const played = [];
  for (const { n, step } of planned) {
    let produced;
    try {
      produced = await io.play(step);
    } catch (err) {
      return { played, failed: { n, step, error: String(err?.message ?? err).split("\n")[0] } };
    }
    played.push(n);
    if (CHECKS.has(step.kind) && produced?.pass === false) return { played, check: { n, step, verdict: produced } };
    if (target && pathMatches(target, pathOf(io.here()))) return { played, arrived: n };
  }
  return { played };
}

const retouches = new WeakMap();

export function countRetouch(take, key, from) {
  const counts = retouches.get(take) ?? new Map();
  retouches.set(take, counts);
  const used = (counts.get(key) ?? 0) + (from > 1 ? 1 : 0);
  if (used > MAX_RETOUCHES) throw new Error(t("errors.replay_too_many_retouches", { case: key, max: MAX_RETOUCHES }));
  counts.set(key, used);
  return used;
}

const label = (step) => step.label || autoLabel(step) || step.kind;

function leftLines(planned, after) {
  const left = planned.filter((p) => p.n > after);
  const lines = left.slice(0, LEFT_LINES).map((p) => `${p.n}. ${label(p.step)}`);
  if (left.length > LEFT_LINES) lines.push(t("text.replay_more_left", { count: left.length - LEFT_LINES }));
  return lines;
}

export function describeOutcome(out, { key, total, planned, used, url = "", page, checkIndex }) {
  if (out.arrived) {
    return [t("text.replay_arrived", { case: key, path: pathOf(url), step: out.arrived, total }),
      ...(out.arrived < total ? [t("text.replay_not_played", { from: out.arrived + 1, to: total })] : [])].join("\n");
  }
  if (!out.failed && !out.check) {
    return t("text.replay_done", { case: key, count: out.played.length, last: out.played.at(-1), total });
  }
  const stop = out.check ?? out.failed;
  const kept = out.played.length ? [t("text.replay_kept", { count: out.played.length, last: out.played.at(-1) })] : [];
  const left = leftLines(planned, stop.n);
  const leftBlock = left.length ? ["", t("text.replay_left"), ...left] : [];
  if (out.check) {
    const v = out.check.verdict;
    return [t("text.replay_check_failed", { case: key, step: stop.n, total, label: label(stop.step),
      expected: v.expected ?? "", observed: v.observed ?? "" }), ...kept, ...leftBlock, "",
    t("text.replay_how_check", { case: key, index: checkIndex ?? "", next: stop.n + 1 })].join("\n");
  }
  const pageBlock = page ? ["", t("text.replay_page_now", { title: page.title, url: page.url }),
    ...page.elements.slice(0, PAGE_LINES),
    ...(page.elements.length > PAGE_LINES ? [t("text.replay_more_elements", { count: page.elements.length - PAGE_LINES })] : [])] : [];
  const how = stop.n < total
    ? t("text.replay_how_failed", { case: key, step: stop.n, next: stop.n + 1, used, max: MAX_RETOUCHES })
    : t("text.replay_how_failed_last", { step: stop.n });
  return [t("text.replay_step_failed", { case: key, step: stop.n, total, label: label(stop.step), error: stop.error }),
    ...kept, ...pageBlock, ...leftBlock, "", how].join("\n");
}

async function secretOf(name) {
  return (await typedText({ secret: name })).text;
}

export function replayHandlers({ requireSession, describePage, fetchCase = getLibraryCase, secret = secretOf,
  flowsFor = sharedLibrary }) {
  return {
    async evidence_replay(a) {
      const s = requireSession(a.session_id);
      if (!s.take) throw new Error(t("errors.no_take_recording"));
      const key = String(a.case ?? "").trim();
      const from = a.from === undefined || a.from === null ? 1 : Number(a.from);
      const c = await fetchCase(key);
      const planned = stepsToPlay(c?.take, from, key);
      const used = countRetouch(s.take, key, from);
      let lib = null;
      const play = async (raw) => {
        const step = stepSchema.parse(asCase(raw, a.as_case));
        if (step.kind === "use") {
          lib ??= await flowsFor(a.task_id || s.meta?.task_id);
          return s.take.performFlow(step, compileSteps([step], lib));
        }
        return s.take.perform(step, step.kind === "fill" && step.secret ? await secret(step.secret) : undefined);
      };
      const out = await playUntilFailure(planned, { play, here: () => s.page.url() }, { until: a.until ?? "" });
      const page = out.failed ? await describePage(s).catch(() => null) : null;
      const checkIndex = out.check ? s.take.entries().at(-1)?.index : undefined;
      const body = describeOutcome(out, { key, total: c.take.steps.length, planned, used, url: s.page.url(), page,
        checkIndex });
      return { content: [{ type: "text", text: body }] };
    },
  };
}

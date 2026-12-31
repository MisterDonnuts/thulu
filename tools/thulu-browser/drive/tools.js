
import { t } from "../i18n.js";
import { busFor } from "../lib/live-bus.js";
import { askExecutor, executorContext } from "../lib/octopus.js";
import { carryLedger, goalOf, goalParts } from "./core/ledger.js";
import { driveWeb } from "./web/drive.js";

const WAIT_MS = Number(process.env.DRIVE_WAIT_MS || 240_000);
const PAUSE_MS = Number(process.env.DRIVE_PAUSE_MS || 8 * 60_000);
export const COACH_ROUNDS = 3;
const runs = new Map();
const memo = new Map();
const memoOf = new Map();
const MEMO_MAX = 500;

export const DRIVE_TOOLS = [
  {
    name: "browser_drive",
    description: t("tools.browser_drive.description"),
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        goal: { type: "string", description: t("tools.browser_drive.params.goal") },
        goals: {
          type: "array",
          description: t("tools.browser_drive.params.goals"),
          items: {
            type: "object",
            properties: {
              do: { type: "string" },
              done_when: { type: "string" },
              check: { type: "boolean" },
              steps: { type: "array", items: { type: "string" } },
            },
            required: ["do"],
          },
        },
        part_ok: { type: "boolean", description: t("tools.browser_drive.params.part_ok") },
        hint: { type: "string", description: t("tools.browser_drive.params.hint") },
        secrets: { type: "array", items: { type: "string" }, description: t("tools.browser_drive.params.secrets") },
        values: { type: "object", additionalProperties: { type: "string" }, description: t("tools.browser_drive.params.values") },
        max_steps: { type: "integer", description: t("tools.browser_drive.params.max_steps") },
        stop: { type: "boolean", description: t("tools.browser_drive.params.stop") },
      },
      required: ["session_id"],
    },
  },
];

function text(s) {
  return { content: [{ type: "text", text: s }] };
}

export function report(out, round = 1) {
  const p = { reason: out.reason, steps: out.steps.length, calls: out.calls, s: Math.max(1, Math.round(out.ms / 1000)) };
  const head = {
    done: () => t("text.drive_ended_done", p),
    stuck: () => t("text.drive_ended_stuck", p),
    step_limit: () => t("text.drive_ended_step_limit", p),
    stopped: () => t("text.drive_ended_stopped", p),
    incomplete: () => t("text.drive_ended_incomplete", p),
    crashed: () => t("text.drive_ended_crashed", p),
    needs_help: () => t("text.drive_ended_needs_help", p),
  }[out.result] ?? (() => t("text.drive_ended_error", p));
  const lines = [head()];
  for (const s of out.steps) {
    lines.push(s.ok ? t("text.drive_step_ok", { n: s.n, summary: s.summary })
      : t("text.drive_step_failed", { n: s.n, kind: s.kind, error: s.error }));
  }
  if (out.parts?.length) {
    lines.push(t("text.drive_parts_head"));
    for (const part of out.parts) {
      if (part.done) lines.push(t("text.drive_part_done", { n: part.n, proof: part.proof }));
      else if (part.unsure) lines.push(t("text.drive_part_unsure", { n: part.n, text: part.text.slice(0, 160) }));
      else lines.push(t("text.drive_part_pending", { n: part.n, text: part.text.slice(0, 160) }));
      for (const x of part.steps ?? []) {
        if (x.unsure) lines.push(t("text.drive_step_unsure", { text: x.text.slice(0, 160) }));
        else if (!x.done) lines.push(t("text.drive_step_left", { text: x.text.slice(0, 160) }));
      }
    }
  }
  if (out.result === "incomplete") lines.push(t("text.drive_incomplete_next"));
  if (out.result === "crashed") lines.push(t("text.drive_crashed_next"));
  if (out.parts?.some((x) => x.unsure)) lines.push(t("text.drive_unsure_next"));
  if (out.result === "stuck" || out.result === "step_limit") {
    if (out.at?.url) {
      const where = out.at.title ? `${out.at.title} (${out.at.url})` : out.at.url;
      lines.push(t("text.drive_stopped_at", { where }));
    }
    lines.push(round < COACH_ROUNDS ? t("text.drive_coach", { round, max: COACH_ROUNDS })
      : t("text.drive_coach_last", { round }));
  }
  return lines.join("\n");
}

export function pauseReport(req, round = 1) {
  const where = req.title ? `${req.title} (${req.url})` : req.url;
  if (req.kind === "checkpoint") {
    return t("text.drive_checkpoint", { n: req.part.n, text: req.part.text, when: req.part.done_when || "-", proof: req.part.proof, where,
      next: req.next ?? "-", round });
  }
  if (req.kind === "commit") {
    const parts = (req.parts ?? []).map((p) => `${p.text}${p.done_when ? ` (done when: ${p.done_when})` : ""}`).join("; ") || "-"; // i18n-ignore text the agent reads
    return t("text.drive_commit", { where, target: req.target ?? "-", parts, round });
  }
  const options = (req.options ?? []).map((o) => `${o.option} (${o.p})`).join("; ") || "-";
  const part = req.part ? t("text.drive_help_part", { n: req.part.n, text: req.part.text }) : "";
  if (req.need === "value") return t("text.drive_help_value", { where, part, fields: (req.fields ?? []).join("; ") || "-", round });
  return t("text.drive_help", { where, part, options, round });
}

async function waitFor(run) {
  let timer;
  const timeout = new Promise((r) => { timer = setTimeout(() => r(null), WAIT_MS); });
  try {
    return await Promise.race([run.done, run.signal.then(() => ({ paused: true })), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function pausable(control) {
  const run = { control, done: null, paused: null, signal: null, wake: () => {} };
  const arm = () => { run.signal = new Promise((r) => { run.wake = r; }); };
  arm();
  run.pause = (req) => new Promise((resolve) => {
    const timer = setTimeout(() => { run.paused = null; arm(); resolve(null); }, PAUSE_MS);
    run.paused = { req, answer: (ans) => { clearTimeout(timer); run.paused = null; arm(); resolve(ans); } };
    run.wake();
  });
  return run;
}

export function driveHandlers({ requireSession, actions, settle, ask = askExecutor, context = currentRun }) {
  return {
    async browser_drive(a) {
      const s = requireSession(a.session_id);
      let run = runs.get(a.session_id);
      const rec = run ? null : await context().catch(() => null);
      const key = memoOf.get(a.session_id) ?? (rec?.run || `session ${a.session_id}`);
      memoOf.set(a.session_id, key);
      if (!memo.has(key) && memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value);
      const prev = memo.get(key);
      const hint = String(a.hint ?? "").trim();
      const goals = Array.isArray(a.goals) ? a.goals.filter((g) => String(g?.do ?? "").trim()) : [];
      if (a.stop) {
        if (!run) return text(t("text.drive_not_running"));
        run.control.stop = true;
        run.paused?.answer(null);
      } else if (run?.paused && (hint || typeof a.part_ok === "boolean" || Object.keys(a.values ?? {}).length)) {
        const m = memo.get(key);
        if (hint && m) m.hints = [...m.hints, hint];
        const values = a.values && typeof a.values === "object" ? a.values : undefined;
        if (values && m) m.values = { ...m.values, ...values };
        run.paused.answer({ hint, partOk: typeof a.part_ok === "boolean" ? a.part_ok : undefined, values });
      } else if (!run) {
        const goal = String(a.goal ?? "").trim() || (goals.length ? goalOf(goals) : "") || (hint ? prev?.goal ?? "" : "");
        if (!goal) {
          if (prev?.last && !prev.read) {
            prev.read = true;
            return text(report(prev.last, prev.round));
          }
          throw new Error(t("errors.drive_goal_required"));
        }
        if (!s.take) throw new Error(t("errors.drive_take_required"));
        const same = Boolean(prev) && sameGoal(prev.goal, goal);
        const m = {
          goal, session: a.session_id, round: same ? prev.round + 1 : 1,
          hints: [...(same ? prev.hints : []), ...(hint ? [hint] : [])],
          earlier: same ? prev.earlier : [],
          facts: prev?.facts ?? [],
          goals: goals.length ? goals : same ? prev.goals : [],
          ledger: null,
          secrets: Array.isArray(a.secrets) ? a.secrets.map(String) : same ? prev.secrets : [],
          values: a.values && typeof a.values === "object" ? a.values : same ? prev.values : {},
          last: null, read: false,
        };
        m.ledger = carryLedger(goal, prev?.ledger, prev?.session === a.session_id, m.goals);
        memo.set(key, m);
        const bus = busFor(a.session_id);
        const control = { stop: false };
        run = pausable(control);
        run.done = driveWeb({
          page: () => s.page, actions: actions(s), ask, settle, goal, control, pause: run.pause,
          secrets: m.secrets, values: m.values, hints: m.hints, earlier: m.earlier.slice(-8), ledger: m.ledger, facts: m.facts,
          maxSteps: a.max_steps, images: rec?.images,
          emit: (data) => bus.emit("drive", { ...data, at: new Date().toISOString() }),
        }).catch((err) => ({ result: "error", reason: String(err?.message ?? err).split("\n")[0], steps: [], history: [], calls: 0, ms: 0 }))
          .then((out) => {
            m.earlier = [...m.earlier, ...(out.history ?? []).map((h) => `round ${m.round}, ${h}`)].slice(-30); // i18n-ignore text the executor reads
            m.last = out;
            if (out.parts?.length) m.ledger = out.parts;
            if (out.facts) m.facts = out.facts;
            return out;
          })
          .finally(() => runs.delete(a.session_id));
        runs.set(a.session_id, run);
        bus.emit("drive", { state: "started", goal, round: m.round, hint, at: new Date().toISOString() });
      }
      const out = await waitFor(run);
      if (!out) return text(t("text.drive_still_running"));
      if (out.paused) {
        return text(run.paused ? pauseReport(run.paused.req, memo.get(key)?.round ?? 1) : t("text.drive_still_running"));
      }
      const m = memo.get(key);
      if (m) m.read = true;
      return text(report(out, m?.round ?? 1));
    },
  };
}

export function answerDrive(sessionId, { pick = "", hint = "" } = {}) {
  const run = runs.get(sessionId);
  if (!run?.paused || run.paused.req.kind !== "help" || !(pick || hint)) return false;
  const m = memo.get(memoOf.get(sessionId));
  if (hint && m) m.hints = [...m.hints, hint];
  run.paused.answer({ by: "person", pick, hint });
  return true;
}

export function holdDrive(sessionId) {
  const run = runs.get(sessionId);
  if (!run) return false;
  run.control.stop = true;
  run.paused?.answer(null);
  return true;
}

export function stopDrive(sessionId) {
  const run = runs.get(sessionId);
  if (run) run.control.stop = true;
  const key = memoOf.get(sessionId);
  memoOf.delete(sessionId);
  if (key?.startsWith("session ")) memo.delete(key);
}

export function sameGoal(a, b) {
  const key = (x) => String(x).toLowerCase().replace(/\s+/g, " ").trim();
  if (key(a) === key(b)) return true;
  const pa = goalParts(a).map(key);
  const pb = new Set(goalParts(b).map(key));
  return pa.length >= 2 && pa.length === pb.size && pa.filter((x) => pb.has(x)).length * 2 >= pa.length;
}

async function currentRun() {
  const ctx = await executorContext();
  return { run: ctx?.run ?? null, images: ctx?.images };
}

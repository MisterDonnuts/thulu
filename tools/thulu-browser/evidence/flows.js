import { t } from "../i18n.js";
import { getRecording, getTaskFlows } from "../lib/octopus.js";
import { compileSteps } from "./library.js";
import { flowsAt } from "./page-path.js";
import { parseLibrary, stepSchema } from "./schema.js";

const SESSION = { type: "string", description: t("params.session_id") };
const TASK = { type: "string", description: t("tools.evidence_flows.params.task_id") };

export const FLOW_TOOLS = [
  {
    name: "evidence_flows",
    description: t("tools.evidence_flows.description"),
    inputSchema: {
      type: "object",
      properties: { session_id: SESSION, task_id: TASK },
      required: ["session_id"],
    },
  },
  {
    name: "evidence_use_flow",
    description: t("tools.evidence_use_flow.description"),
    inputSchema: {
      type: "object",
      properties: {
        session_id: SESSION,
        flow: { type: "string", description: t("tools.evidence_use_flow.params.flow") },
        params: { type: "object", additionalProperties: { type: "string" }, description: t("tools.evidence_use_flow.params.params") },
        task_id: TASK,
      },
      required: ["session_id", "flow"],
    },
  },
];

export const usesFlows = (steps) => (steps ?? []).some((s) => s.kind === "use");

export async function sharedLibrary(taskId) {
  const raw = taskId
    ? await getTaskFlows(taskId).then((r) => r?.library, () => null)
    : await getRecording().then((r) => r?.library, () => null);
  return parseLibrary(raw ?? {});
}

export async function libraryFor(take, given, taskId) {
  const own = parseLibrary(given ?? {});
  if (!usesFlows(take.steps)) return own;
  const shared = await sharedLibrary(taskId);
  return { targets: { ...shared.targets, ...own.targets }, flows: { ...shared.flows, ...own.flows } };
}

function describeFlow(f) {
  const params = f.params?.length ? ` (${f.params.join(", ")})` : "";
  const where = f.start ? t("text.flow_starts_on", { path: f.start }) : t("text.flow_opens_its_page");
  return `- ${f.name}${params}: ${f.description || t("text.flow_steps", { count: f.steps.length })} · ${where}`;
}

export function flowHandlers({ requireSession }) {
  return {
    async evidence_flows(a) {
      const s = requireSession(a.session_id);
      const lib = await sharedLibrary(a.task_id || s.meta?.task_id);
      const here = flowsAt(lib, s.page.url());
      if (!here.length) return text(t("text.no_flows_here"));
      return text([t("text.flows_here"), ...here.map(describeFlow), "", t("text.flows_how")].join("\n"));
    },

    async evidence_use_flow(a) {
      const s = requireSession(a.session_id);
      if (!s.take) throw new Error(t("errors.no_take_recording"));
      const use = stepSchema.parse({ kind: "use", flow: a.flow, ...(a.params ? { params: a.params } : {}) });
      const lib = await sharedLibrary(a.task_id || s.meta?.task_id);
      const steps = compileSteps([use], lib);
      await s.take.performFlow(use, steps);
      return text(t("text.flow_used", { flow: a.flow, count: steps.length }));
    },
  };
}

const text = (body) => ({ content: [{ type: "text", text: body }] });

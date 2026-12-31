import { api } from "./api";

export type FlowState = "active" | "proposed";
export type FlowSource = "person" | "induced";

export interface FlowStep {
  kind: string;
  label?: string;
  target?: string;
  url?: string;
  key?: string;
  value?: string;
  secret?: string;
  flow?: string;
}

export interface Flow {
  id: string;
  project_id: string;
  name: string;
  description: string;
  params: string[];
  start_path: string;
  steps: FlowStep[];
  version: number;
  state: FlowState;
  source: FlowSource;
  seen_in: number;
  used_by: Array<{ id: string; key: string }>;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface FlowVersion {
  version: number;
  description: string;
  params: string[];
  start_path: string;
  steps: FlowStep[];
  created_by: string;
  created_at: string;
}

export interface FlowPatch {
  description?: string;
  params?: string[];
  start_path?: string;
  steps?: FlowStep[];
}

const enc = encodeURIComponent;
const projectFlows = (projectId: string) => `/evidence/projects/${enc(projectId)}/flows`;

export async function listFlows(projectId: string): Promise<Flow[]> {
  return (await api.get<{ flows: Flow[] }>(projectFlows(projectId))).flows;
}

export async function induceFlows(projectId: string): Promise<Flow[]> {
  return (await api.post<{ proposed: Flow[] }>(`${projectFlows(projectId)}/induce`, {})).proposed;
}

export function decideFlow(id: string, approve: boolean): Promise<Flow> {
  return api.post<Flow>(`/evidence/flows/${enc(id)}/decide`, { approve });
}

export function updateFlow(id: string, patch: FlowPatch): Promise<Flow> {
  return api.patch<Flow>(`/evidence/flows/${enc(id)}`, patch);
}

export async function flowVersions(id: string): Promise<FlowVersion[]> {
  return (await api.get<{ versions: FlowVersion[] }>(`/evidence/flows/${enc(id)}/versions`))
    .versions;
}

export function flowStepText(s: FlowStep): string {
  if (s.label) return s.label;
  const what = s.target ?? s.url ?? s.key ?? s.flow ?? "";
  const value = s.secret ? "$" + s.secret : (s.value ?? "");
  return [s.kind, what, value && `= ${value}`].filter(Boolean).join(" ");
}

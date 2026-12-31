import { api } from "./api";
import type { Flow } from "./test-flows";

export type Here = "verified" | "not_verified" | "";

export interface MapContext {
  environment?: string;
  account?: string;
}

export interface ScreenSummary {
  path: string;
  title: string;
  variants: number;
  cases: number;
  environments: string[];
  last_seen: string;
  here?: Here;
}

export interface MapPlace {
  environment_id: string;
  environment: string;
  accounts: string[];
}

export interface MapOverview {
  screens: ScreenSummary[];
  places: MapPlace[];
}

export interface Sighting {
  environment_id: string;
  environment: string;
  account: string;
  version: string;
  case_id: string;
  case_key: string;
  seen_at: string;
}

export interface ScreenVariant {
  id: string;
  fingerprint: string;
  title: string;
  first_seen: string;
  last_seen: string;
  here?: Here;
}

export interface MapMove {
  action: string;
  path: string;
  times: number;
  last_seen: string;
}

export interface ScreenDetail {
  path: string;
  title: string;
  here?: Here;
  variants: ScreenVariant[];
  sightings: Sighting[];
  out: MapMove[];
  in: MapMove[];
  cases: Array<{ id: string; key: string }>;
  flows: Flow[];
}

export interface RouteStep {
  from: string;
  action: string;
  to: string;
}

export interface MapCoverage {
  screens: number;
  not_verified_here: string[];
  stale: string[];
  one_case: string[];
}

const enc = encodeURIComponent;

function mapPath(
  projectId: string,
  sub = "",
  params: Record<string, string | undefined> = {},
): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return `/evidence/projects/${enc(projectId)}/map${sub}${s ? `?${s}` : ""}`;
}

export function getMap(projectId: string, c: MapContext): Promise<MapOverview> {
  return api.get<MapOverview>(mapPath(projectId, "", { ...c }));
}

export function getScreen(projectId: string, path: string, c: MapContext): Promise<ScreenDetail> {
  return api.get<ScreenDetail>(mapPath(projectId, "/screen", { path, ...c }));
}

export function getRoute(
  projectId: string,
  from: string,
  to: string,
): Promise<{ found: boolean; steps: RouteStep[] | null }> {
  return api.get(mapPath(projectId, "/route", { from, to }));
}

export function getCoverage(projectId: string, c: MapContext): Promise<MapCoverage> {
  return api.get<MapCoverage>(mapPath(projectId, "/coverage", { ...c }));
}

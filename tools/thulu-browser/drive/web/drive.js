import { drive, pack } from "../core/drive.js";
import { webSurface } from "./surface.js";

export function driveWeb(o) {
  const { page, actions, settle, shot, ...rest } = o;
  return drive({ ...rest, surface: webSurface({ page, actions, settle, shot, trialMs: pack().trial_ms }) });
}

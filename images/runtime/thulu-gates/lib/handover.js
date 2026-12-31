import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HOME_ENV = "THULU_GATES_HOME";
export const HANDED_ENV = "THULU_GATES_HANDED";

function real(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export function handOver(args, selfURL, { env = process.env, spawn = spawnSync, node = process.execPath } = {}) {
  const home = env[HOME_ENV];
  if (!home || env[HANDED_ENV]) return null;
  const self = dirname(dirname(fileURLToPath(selfURL)));
  const target = join(home, "bin", "thulu-gates.js");
  if (real(home) === real(self) || !existsSync(target)) return null;
  const r = spawn(node, [target, ...args], { stdio: "inherit", env: { ...env, [HANDED_ENV]: "1" } });
  if (r.error) return 1;
  if (r.signal) return 128 + (constants.signals[r.signal] ?? 1);
  return r.status ?? 1;
}

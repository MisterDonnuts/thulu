import { t } from "../i18n";
import type { LLMProfile } from "./llm-profiles";
import { runnerLabel, type EngineState, type Runner } from "./runners";
import { esc } from "./ui";

export function engineStateText(st: EngineState, engineLabel: string): string {
  if (!st.installed) return t("lib.llm_machine.state.not_installed", { engine: engineLabel });
  if (!st.logged_in) return t("lib.llm_machine.state.not_logged_in", { engine: engineLabel });
  return t("lib.llm_machine.state.logged_in");
}

function engineStateOn(runnerID: string, engine: string, profiles: LLMProfile[]) {
  return profiles.find((p) => p.runner_id === runnerID && p.engine === engine && p.engine_state)
    ?.engine_state;
}

export interface MachineChoice {
  id: string;
  label: string;
}

export function machineChoices(
  runners: Runner[] | null,
  engine: string,
  engineLabel: string,
  profiles: LLMProfile[],
  editing: LLMProfile | null,
  now = Date.now(),
): MachineChoice[] {
  const current = editing?.runner_id ?? "";
  const out = (runners ?? [])
    .filter((r) => !r.revoked_at || r.id === current)
    .map((r) => {
      const st = engineStateOn(r.id, engine, profiles);
      const parts = [runnerLabel(r, now), st ? engineStateText(st, engineLabel) : ""];
      return { id: r.id, label: parts.filter(Boolean).join(" · ") };
    });
  if (current && !out.some((c) => c.id === current))
    out.unshift({ id: current, label: editing?.runner_name ?? current });
  return out;
}

export interface ProfileTrouble {
  state: string;
  tone: "danger" | "warn";
  html: string;
}

export interface MachineContext {
  runner?: Runner;
  runnersOff?: boolean;
  engineLabel: string;
  loginCommand?: string;
}

function loginNote(machine: string, ctx: MachineContext): string {
  const engine = ctx.engineLabel;
  return ctx.loginCommand
    ? t("lib.llm_machine.note.not_logged_in_html", {
        engine: esc(engine),
        runner: esc(machine),
        command: esc(ctx.loginCommand),
      })
    : esc(t("lib.llm_machine.note.not_logged_in", { engine, runner: machine }));
}

const ENGINE_REPORT_PROTOCOL = 2;

function notReportedText(machine: string, ctx: MachineContext): string {
  const r = ctx.runner;
  const outdated = !!r?.last_seen_at && (r.protocol ?? 0) < ENGINE_REPORT_PROTOCOL;
  const key = outdated
    ? "lib.llm_machine.note.not_reported"
    : "lib.llm_machine.note.not_reported_start";
  return t(key, { engine: ctx.engineLabel, runner: machine });
}

function engineTrouble(
  st: EngineState | undefined,
  machine: string,
  ctx: MachineContext,
): ProfileTrouble | null {
  if (!st)
    return {
      state: t("lib.llm_machine.badge.not_reported"),
      tone: "warn",
      html: esc(notReportedText(machine, ctx)),
    };
  if (!st.installed)
    return {
      state: t("lib.llm_machine.badge.missing"),
      tone: "danger",
      html: esc(
        [
          t("lib.llm_machine.note.not_installed", { engine: ctx.engineLabel, runner: machine }),
          st.error,
        ]
          .filter(Boolean)
          .join(" "),
      ),
    };
  if (!st.logged_in)
    return {
      state: t("lib.llm_machine.badge.not_logged_in"),
      tone: "danger",
      html: loginNote(machine, ctx),
    };
  return null;
}

export function machineName(p: LLMProfile, runner?: Runner): string {
  return runner?.name ?? p.runner_name ?? p.runner_id ?? "";
}

export function machineTrouble(p: LLMProfile, ctx: MachineContext): ProfileTrouble | null {
  const { runner } = ctx;
  const machine = machineName(p, runner);
  if (ctx.runnersOff)
    return {
      state: t("lib.llm_machine.badge.runners_off"),
      tone: "danger",
      html: esc(t("lib.llm_machine.note.runners_off")),
    };
  if (runner?.revoked_at)
    return {
      state: t("lib.llm_machine.badge.revoked"),
      tone: "danger",
      html: esc(t("lib.llm_machine.note.revoked", { runner: machine })),
    };
  const engine = engineTrouble(p.engine_state, machine, ctx);
  if (!runner || runner.online) return engine;
  const offline = esc(t("lib.llm_machine.note.offline", { runner: machine }));
  return {
    state: t("lib.llm_machine.badge.offline"),
    tone: "danger",
    html: engine?.tone === "danger" ? `${offline} ${engine.html}` : offline,
  };
}

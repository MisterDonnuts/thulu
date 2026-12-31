import { t, tParts, SLOT } from "../../i18n";
import { relTime } from "../activity";
import { api, ApiError } from "../api";
import { buttonHTML } from "../ui/button";
import { confirmDialog } from "../ui/confirm";
import { esc } from "../ui/dom";
import { listRowHTML } from "../ui/list-row";
import type { makeToast } from "../ui/toast";

export interface EngineMachine {
  runner_id: string;
  name: string;
  online: boolean;
  version?: string;
  update_available: boolean;
  can_update: boolean;
  update?: { id: string; state: "requested" | "running" | "done" | "failed"; detail?: string };
}

export interface EngineVersion {
  engine: string;
  label: string;
  pinned: string;
  chosen?: string;
  current: string;
  latest?: string;
  update_available: boolean;
  installing?: string;
  failed_version?: string;
  error?: string;
  machines: EngineMachine[];
}

export interface EngineVersions {
  engines: EngineVersion[];
  can_change: boolean;
  lookups_off: boolean;
  checked_at?: string;
  check_error?: string;
}

export interface VersionLine {
  where: string;
  version: string;
  note?: string;
  failed?: boolean;
  current?: boolean;
  actionsHTML?: string;
}

const updateLabel = (version: string, again: boolean) =>
  again
    ? t("settings.engine_version.buttons.retry", { version })
    : t("settings.engine_version.buttons.update", { version });

const button = (label: string, attrs: Record<string, string>, ghost = false) =>
  buttonHTML({ label, size: "sm", variant: ghost ? "ghost" : "default", attrs });

export function machineLine(m: EngineMachine, e: EngineVersion): VersionLine {
  const state = m.update?.state;
  const detail = m.update?.detail ?? "";
  const latest = e.latest ?? "";
  const line: VersionLine = {
    where: m.name,
    version: m.version ?? t("settings.engine_version.machines.unknown"),
  };
  if (state === "requested")
    return { ...line, note: t("settings.engine_version.machines.requested") };
  if (state === "running")
    return { ...line, note: t("settings.engine_version.machines.running", { version: latest }) };
  if (!m.update_available) return { ...line, current: !!m.version && !!e.latest };
  if (!m.can_update)
    return { ...line, note: t("settings.engine_version.machines.too_old", { engine: e.label }) };
  if (!m.online)
    return { ...line, note: t("settings.engine_version.machines.offline", { version: latest }) };
  const failed = state === "failed";
  const note =
    state === "done"
      ? t("settings.engine_version.machines.still_behind", { version: line.version, detail }).trim()
      : failed
        ? t("settings.engine_version.machines.failed", { detail }).trim()
        : undefined;
  return {
    ...line,
    note,
    failed,
    actionsHTML: button(updateLabel(latest, failed), {
      "data-eng": "update-machine",
      "data-engine": e.engine,
      "data-id": m.runner_id,
    }),
  };
}

export function containerLine(e: EngineVersion, v: EngineVersions): VersionLine {
  const line: VersionLine = {
    where: e.machines.length ? t("settings.engine_version.containers") : "",
    version: e.current,
  };
  if (e.installing)
    return {
      ...line,
      note: t("settings.engine_version.installing", { version: e.installing, current: e.current }),
    };
  const failed = e.failed_version
    ? t("settings.engine_version.failed", {
        version: e.failed_version,
        error: e.error ?? "",
      }).trim()
    : "";
  if (!v.can_change)
    return {
      ...line,
      note: failed || (e.update_available ? t("settings.engine_version.ask_operator") : undefined),
      failed: !!failed,
      current: !!e.latest && !e.update_available,
    };
  const to = e.update_available ? e.latest : e.failed_version;
  const reset = e.chosen
    ? button(
        t("settings.engine_version.buttons.reset", { version: e.pinned }),
        { "data-eng": "reset-version", "data-engine": e.engine },
        true,
      )
    : "";
  const update = to
    ? button(updateLabel(to, to === e.failed_version), {
        "data-eng": "update-version",
        "data-engine": e.engine,
        "data-to": to,
      })
    : "";
  return {
    ...line,
    note: failed || undefined,
    failed: !!failed,
    current: !!e.latest && !to,
    actionsHTML: reset + update,
  };
}

function lineTitleHTML(l: VersionLine): string {
  const version = `<span class="mono">${esc(l.version)}</span>`;
  if (!l.where) return version;
  return tParts("settings.engine_version.on", { version: SLOT, where: SLOT })
    .map((part, i) => (i === 1 ? version : i === 3 ? esc(l.where) : esc(part)))
    .join("");
}

function lineHTML(l: VersionLine): string {
  const note = l.note ? esc(l.note) : "";
  return listRowHTML({
    flush: true,
    wrap: "all",
    titleHTML: lineTitleHTML(l),
    metaHTML: note && l.failed ? `<span class="text-danger">${note}</span>` : note,
    aside: l.current ? t("settings.engine_version.up_to_date") : undefined,
    actionsHTML: l.actionsHTML,
  });
}

export function versionLinesHTML(e: EngineVersion, v: EngineVersions): string {
  return [...e.machines.map((m) => machineLine(m, e)), containerLine(e, v)].map(lineHTML).join("");
}

export function versionFootHTML(v: EngineVersions, checking: boolean): string {
  if (v.lookups_off) return esc(t("settings.engine_version.lookups_off"));
  const text = v.check_error
    ? `<span class="text-danger">${esc(t("settings.engine_version.check_failed", { error: v.check_error.replace(/\.$/, "") }))}</span>`
    : esc(
        v.checked_at
          ? t("settings.engine_version.checked", { when: relTime(v.checked_at) })
          : t("settings.engine_version.never_checked"),
      );
  if (!v.can_change) return text;
  const check = buttonHTML({
    variant: "link",
    label: checking
      ? t("settings.engine_version.buttons.checking")
      : t("settings.engine_version.buttons.check"),
    attrs: { "data-eng": "check-versions", "aria-busy": checking ? "true" : undefined },
  });
  return `${text} ${check}`;
}

export function pendingWork(v: EngineVersions): boolean {
  return v.engines.some(
    (e) =>
      !!e.installing ||
      e.machines.some(
        (m) => m.online && (m.update?.state === "requested" || m.update?.state === "running"),
      ),
  );
}

export function finishedInstalls(
  before: EngineVersions | null,
  now: EngineVersions,
): Array<{ label: string; version: string; ok: boolean }> {
  return (before?.engines ?? []).flatMap((b) => {
    const e = now.engines.find((x) => x.engine === b.engine);
    if (!b.installing || !e || e.installing) return [];
    return [{ label: e.label, version: b.installing, ok: e.current === b.installing }];
  });
}

const POLL_MS = 3000;

export interface EngineVersionsHandle {
  view(): EngineVersions | null;
  problem(): string;
  checking(): boolean;
  load(): Promise<void>;
  act(d: DOMStringMap): void;
}

export function mountEngineVersions(o: {
  signal: AbortSignal;
  toast: ReturnType<typeof makeToast>;
  onChange: () => void;
}): EngineVersionsHandle {
  const { toast } = o;
  let view: EngineVersions | null = null;
  let problem = "";
  let checking = false;
  let timer = 0;
  o.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });

  const errText = (err: unknown, fallback: string) =>
    err instanceof ApiError && err.message ? err.message : fallback;

  function pollAgain(): void {
    window.clearTimeout(timer);
    if (!o.signal.aborted) timer = window.setTimeout(() => void load(), POLL_MS);
  }

  function show(next: EngineVersions): void {
    const finished = finishedInstalls(view, next);
    view = next;
    problem = "";
    for (const f of finished) {
      const names = { engine: f.label, version: f.version };
      if (f.ok) toast(t("settings.engine_version.toasts.updated", names), "ok");
      else toast(t("settings.engine_version.toasts.failed", names), "err");
    }
    o.onChange();
    window.clearTimeout(timer);
    if (pendingWork(next)) pollAgain();
  }

  async function load(): Promise<void> {
    try {
      show(await api.get<EngineVersions>("/engines/versions"));
    } catch (err) {
      if (view && pendingWork(view)) {
        pollAgain();
        return;
      }
      view = null;
      const quiet = err instanceof ApiError && [403, 404, 503].includes(err.status);
      problem = quiet ? "" : errText(err, t("settings.engine_version.errors.load"));
      o.onChange();
    }
  }

  async function check(): Promise<void> {
    if (checking) return;
    checking = true;
    o.onChange();
    try {
      const next = await api.post<EngineVersions>("/engines/versions/check", {});
      checking = false;
      show(next);
    } catch (err) {
      checking = false;
      toast(errText(err, t("settings.engine_version.errors.action")), "err", 6000);
      o.onChange();
    }
  }

  const path = (engine: string) => `/engines/${encodeURIComponent(engine)}/version`;

  function update(e: EngineVersion, version: string): void {
    void confirmDialog({
      title: t("settings.engine_version.confirm.update_title", { engine: e.label, version }),
      message: t("settings.engine_version.confirm.update_message", { pinned: e.pinned }),
      confirmLabel: t("settings.engine_version.buttons.update", { version }),
      action: async () => show(await api.put<EngineVersions>(path(e.engine), { version })),
    });
  }

  function reset(e: EngineVersion): void {
    const names = { engine: e.label, version: e.pinned };
    void confirmDialog({
      title: t("settings.engine_version.confirm.reset_title", names),
      message: t("settings.engine_version.confirm.reset_message"),
      confirmLabel: t("settings.engine_version.buttons.reset", { version: e.pinned }),
      action: async () => {
        show(await api.del<EngineVersions>(path(e.engine)));
        toast(t("settings.engine_version.toasts.reset", names), "ok");
      },
    });
  }

  async function updateMachine(e: EngineVersion, id: string): Promise<void> {
    try {
      const m = await api.post<EngineMachine>(
        `/runners/${encodeURIComponent(id)}/engines/${encodeURIComponent(e.engine)}/update`,
        {},
      );
      toast(t("settings.engine_version.toasts.machine_requested", { machine: m.name }), "ok");
      await load();
    } catch (err) {
      toast(errText(err, t("settings.engine_version.errors.action")), "err", 6000);
    }
  }

  return {
    view: () => view,
    problem: () => problem,
    checking: () => checking,
    load,
    act(d) {
      if (d.eng === "check-versions") void check();
      const e = view?.engines.find((x) => x.engine === d.engine);
      if (!e) return;
      if (d.eng === "update-version" && d.to) update(e, d.to);
      if (d.eng === "reset-version") reset(e);
      if (d.eng === "update-machine" && d.id) void updateMachine(e, d.id);
    },
  };
}

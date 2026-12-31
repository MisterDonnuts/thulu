import { api, ApiError } from "./api";
import { withSaved } from "./keep-unseen";
import { loadState } from "./load-state";
import { activeRunners, loadRunnerRepos, loadRunners, runnerLabel, type Runner } from "./runners";
import { calloutHTML, clearFormErrors, esc, makeToast, setFieldError } from "./ui";
import { t } from "../i18n";

export interface PlacedProject {
  id: string;
  name: string;
  source?: string;
  runner_id?: string;
  runner_path?: string;
}

export interface RunnerPlaceEls {
  where: HTMLSelectElement;
  path: HTMLInputElement;
  pathField: HTMLElement;
  list: HTMLDataListElement;
  note: HTMLElement;
  save: HTMLButtonElement;
  panel: HTMLElement;
}

const THULU = "";
const toast = makeToast(3500);

export function codeOnlyOnRunner(p: PlacedProject): boolean {
  return p.source === "runner";
}

export function placeBody(
  runnerID: string,
  path: string,
): { runner_id: string; runner_path: string } {
  return { runner_id: runnerID, runner_path: runnerID ? path.trim() : "" };
}

export interface RunnerPlace {
  render: (p: PlacedProject) => Promise<void>;
  runners: () => Runner[];
}

export function runnerPlace(
  els: RunnerPlaceEls,
  onSaved: (p: PlacedProject) => void,
  onRead: () => void = () => undefined,
): RunnerPlace {
  let project: PlacedProject | null = null;
  let runners: Runner[] = [];
  let unread = false;
  const state = loadState(els.where.closest<HTMLElement>(".field") ?? els.panel, {
    title: () => t("lib.runner_place.errors.machines"),
    retry: () =>
      void read().then(() => {
        paintMachines(els.where.value);
        onRead();
      }),
  });

  async function read() {
    try {
      runners = await loadRunners();
      unread = false;
    } catch (e) {
      unread = !(e instanceof ApiError && e.status === 503);
      if (unread) return state.failed(e);
      runners = [];
    }
    state.ok();
  }

  function noteHTML(): string {
    const id = els.where.value;
    if (!id) return "";
    const r = runners.find((x) => x.id === id);
    return calloutHTML({
      tone: "info",
      icon: "monitor",
      body: t("lib.runner_place.login_note", { name: r?.name ?? t("lib.runners.badge.unknown") }),
    });
  }

  function syncFields() {
    const onMachine = els.where.value !== THULU;
    els.pathField.hidden = !onMachine;
    els.note.innerHTML = noteHTML();
  }

  async function fillFolders(runnerID: string) {
    els.list.innerHTML = "";
    if (!runnerID) return;
    try {
      const repos = await loadRunnerRepos(runnerID);
      if (els.where.value !== runnerID) return;
      els.list.innerHTML = repos.repos
        .filter((r) => !r.project_id || r.project_id === project?.id)
        .map(
          (r) =>
            `<option value="${esc(r.path)}">${esc([r.name, r.branch].filter(Boolean).join(" · "))}</option>`,
        )
        .join("");
    } catch {
      return;
    }
  }

  function paintMachines(selected: string) {
    if (!project) return;
    const current = project.runner_id ?? "";
    const machines = runners
      .filter((r) => !r.revoked_at || r.id === current)
      .map((r) => ({
        value: r.id,
        label: t("lib.runner_place.on_machine", { label: runnerLabel(r) }),
      }));
    const thulu = `<option value="${THULU}"${codeOnlyOnRunner(project) ? " disabled" : ""}>${esc(t("lib.runner_place.in_thulu"))}</option>`;
    els.where.innerHTML =
      thulu +
      withSaved(machines, current)
        .map((m) => `<option value="${esc(m.value)}">${esc(m.label)}</option>`)
        .join("");
    els.where.value = selected;
    els.panel.hidden = !unread && !activeRunners(runners).length && !current;
    syncFields();
    void fillFolders(els.where.value);
  }

  function paint() {
    if (!project) return;
    paintMachines(project.runner_id ?? "");
    els.path.value = project.runner_path ?? "";
  }

  els.where.addEventListener("change", () => {
    if (els.where.value !== (project?.runner_id ?? "")) els.path.value = "";
    else els.path.value = project?.runner_path ?? "";
    syncFields();
    void fillFolders(els.where.value);
  });

  els.save.addEventListener("click", () => void save());

  async function save() {
    if (!project) return;
    clearFormErrors(els.panel);
    const body = placeBody(els.where.value, els.path.value);
    if (body.runner_id && !body.runner_path.startsWith("/")) {
      setFieldError(els.path, t("lib.runner_place.errors.path_required"), { focus: true });
      return;
    }
    els.save.disabled = true;
    try {
      const saved = await api.patch<PlacedProject>(
        `/projects/${encodeURIComponent(project.id)}`,
        body,
      );
      project = saved;
      onSaved(saved);
      toast(t("lib.runner_place.saved"), "ok");
      paint();
    } catch (e) {
      setFieldError(
        body.runner_id ? els.path : els.where,
        t("lib.runner_place.errors.save", { error: e instanceof ApiError ? e.message : String(e) }),
      );
    } finally {
      els.save.disabled = false;
    }
  }

  return {
    async render(p: PlacedProject): Promise<void> {
      project = p;
      await read();
      paint();
      onRead();
    },
    runners: (): Runner[] => runners,
  };
}

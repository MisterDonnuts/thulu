import { api, ApiError } from "../api";
import { bindModal } from "../modal";
import {
  $,
  buttonHTML,
  confirmDialog,
  listRowHTML,
  makeToast,
  setFormError,
  stepListHTML,
  type ButtonVariant,
  type StepItem,
} from "../ui";
import { t } from "../../i18n";
import { accountName } from "./account";

const toast = makeToast(3500);

export type LoginPhase = "" | "preparing" | "waiting_code" | "failed";

export interface EngineLogin {
  engine: string;
  connected: boolean;
  pending: boolean;
  phase?: LoginPhase;
  logged_in?: boolean;
  email?: string;
  org?: string;
  method?: string;
}

export interface LoginFlow {
  phase: LoginPhase;
  url?: string;
  error?: string;
}

function loginButton(engine: string, act: string, label: string, variant?: ButtonVariant): string {
  return buttonHTML({
    label,
    size: "sm",
    variant,
    attrs: { "data-eng": act, "data-engine": engine },
  });
}

export function connectedText(l: EngineLogin, engine: string): string {
  const who = accountName(l);
  return who
    ? t("settings.engine_login.toast.connected_as", { who })
    : t("settings.engine_login.toast.connected", { engine });
}

export function loginLineHTML(l: EngineLogin, canUse: boolean): string {
  const preparing = l.phase === "preparing";
  const who = accountName(l);
  const text = !l.connected
    ? t("settings.engine_login.uses_workspace")
    : who
      ? t("settings.engine_login.uses_own_as", { who })
      : t("settings.engine_login.uses_own");
  const actions = l.connected
    ? loginButton(l.engine, "login-disconnect", t("settings.engine_login.disconnect"))
    : l.pending
      ? loginButton(l.engine, "login-cancel", t("settings.engine_login.cancel"), "ghost") +
        loginButton(l.engine, "login-resume", t("settings.engine_login.resume"))
      : loginButton(l.engine, "login-connect", t("settings.engine_login.connect"));
  return listRowHTML({
    flush: true,
    wrap: "all",
    title: text,
    meta:
      l.pending && !l.connected
        ? preparing
          ? t("settings.engine_login.meta_preparing")
          : t("settings.engine_login.meta_pending")
        : undefined,
    actionsHTML: canUse ? actions : undefined,
  });
}

export function loginSteps(
  label: string,
  flow: LoginFlow,
  seconds: number,
  opened: boolean,
): StepItem[] {
  const preparing = flow.phase === "preparing";
  const failed = flow.phase === "failed";
  const ready = flow.phase === "waiting_code";
  return [
    {
      title: t("settings.engine_login.modal.prepare_title", { engine: label }),
      state: failed ? "blocked" : preparing ? "now" : "done",
      detail: preparing ? t("settings.engine_login.modal.preparing", { seconds }) : undefined,
      note: preparing ? t("settings.engine_login.modal.prepare_note") : undefined,
    },
    {
      title: t("settings.engine_login.modal.open_title"),
      state: ready ? (opened ? "done" : "now") : "pending",
      detail: ready ? t("settings.engine_login.modal.open_detail") : undefined,
      action:
        ready && flow.url
          ? {
              label: t("settings.engine_login.modal.open"),
              href: flow.url,
              attrs: { target: "_blank", rel: "noopener noreferrer", "data-el-open": "" }, // i18n-ignore HTML attribute values
            }
          : undefined,
    },
    {
      title: t("settings.engine_login.modal.code_title"),
      state: ready && opened ? "now" : "pending",
    },
  ];
}

function errText(err: unknown, fallback: string): string {
  return err instanceof ApiError && err.message ? err.message : fallback;
}

const path = (engine: string) => `/me/engine-logins/${encodeURIComponent(engine)}`;

const POLL_MS = 1000;

const dlg = {
  engine: "",
  label: "",
  flow: { phase: "" } as LoginFlow,
  opened: false,
  since: 0,
  timer: 0,
  busy: false,
};

let modal: ReturnType<typeof bindModal> | null = null;
let boundTo: HTMLElement | null = null;
let logins: EngineLogin[] = [];
let listFailed = "";
let onChange: () => void = () => undefined;
let labelOf: (engine: string) => string = (engine) => engine;

export function bindEngineLogins(o: {
  onChange: () => void;
  labelOf: (engine: string) => string;
}): void {
  onChange = o.onChange;
  labelOf = o.labelOf;
  bind();
}

export const engineLogins = (): EngineLogin[] => logins;

export const engineLoginsProblem = (): string => listFailed;

export async function loadEngineLogins(): Promise<void> {
  try {
    logins = (await api.get<{ logins: EngineLogin[] }>("/me/engine-logins")).logins;
    listFailed = "";
  } catch (err) {
    logins = [];
    listFailed =
      err instanceof ApiError && (err.status === 404 || err.status === 403)
        ? ""
        : errText(err, t("settings.engine_login.errors.load"));
  }
  onChange();
}

export function actOnLogin(d: DOMStringMap): void {
  const l = logins.find((x) => x.engine === d.engine);
  if (!l) return;
  if (d.eng === "login-connect") void begin(l.engine);
  if (d.eng === "login-resume")
    openDialog(l.engine, { phase: l.phase === "waiting_code" ? "waiting_code" : "preparing" });
  if (d.eng === "login-cancel") void cancel(l.engine);
  if (d.eng === "login-disconnect") void disconnect(l.engine);
}

function bind(): void {
  const overlay = $("el-modal");
  if (boundTo === overlay) return;
  boundTo = overlay;
  modal = bindModal(overlay, {
    onClose: () => {
      const engine = dlg.engine;
      stopPolling();
      dlg.engine = "";
      if (engine)
        void api
          .post(`${path(engine)}/cancel`)
          .catch(() => undefined)
          .then(loadEngineLogins);
    },
  });
  $("el-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (dlg.flow.phase === "failed") void restart();
    else if (dlg.flow.phase === "waiting_code") void complete();
  });
  $("el-code").addEventListener("focus", () => {
    if (dlg.opened || dlg.flow.phase !== "waiting_code") return;
    dlg.opened = true;
    render();
  });
  $("el-steps").addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).closest("[data-el-open]")) return;
    dlg.opened = true;
    render();
    ($("el-code") as HTMLInputElement).focus();
  });
}

async function begin(engine: string): Promise<void> {
  const started: { flow?: LoginFlow } = {};
  const ok = await confirmDialog({
    title: t("settings.engine_login.confirm_use.title", { engine: labelOf(engine) }),
    message: t("settings.engine_login.confirm_use.message"),
    warning: t("settings.engine_login.warning"),
    confirmLabel: t("settings.engine_login.confirm_use.button"),
    action: async () => {
      started.flow = await api.post<LoginFlow>(path(engine));
    },
  });
  if (!ok || !started.flow) return;
  openDialog(engine, started.flow);
  void loadEngineLogins();
}

async function restart(): Promise<void> {
  const engine = dlg.engine;
  if (!engine) return;
  setBusy(true);
  try {
    const flow = await api.post<LoginFlow>(path(engine));
    dlg.flow = flow;
    dlg.opened = false;
    dlg.since = Date.now();
    setFormError($("el-error"), "");
    render();
    poll();
  } catch (err) {
    setFormError($("el-error"), errText(err, t("settings.engine_login.errors.start")));
  } finally {
    setBusy(false);
  }
}

function openDialog(engine: string, flow: LoginFlow): void {
  bind();
  dlg.engine = engine;
  dlg.label = labelOf(engine);
  dlg.flow = flow;
  dlg.opened = false;
  dlg.since = Date.now();
  $("el-modal-title").textContent = t("settings.engine_login.modal.title", { engine: dlg.label });
  const code = $("el-code") as HTMLInputElement;
  code.value = "";
  setFormError($("el-error"), "");
  render();
  modal?.open($("el-modal").querySelector<HTMLElement>("[data-modal-close]"));
  poll();
}

function poll(): void {
  stopPolling();
  if (!dlg.engine || dlg.flow.phase === "failed") return;
  const engine = dlg.engine;
  const tick = async () => {
    if (dlg.engine !== engine) return;
    try {
      const flow = await api.get<LoginFlow>(`${path(engine)}/flow`);
      if (dlg.engine !== engine) return;
      if (flow.phase === "") {
        dlg.flow = { phase: "failed", error: t("settings.engine_login.errors.lost") };
      } else {
        dlg.flow = flow;
      }
    } catch (err) {
      dlg.flow = { phase: "failed", error: errText(err, t("settings.engine_login.errors.lost")) };
    }
    render();
    if (dlg.flow.phase === "preparing") dlg.timer = window.setTimeout(() => void tick(), POLL_MS);
    else void loadEngineLogins();
  };
  if (dlg.flow.phase === "preparing") {
    dlg.timer = window.setTimeout(() => void tick(), POLL_MS);
  } else if (dlg.flow.phase === "waiting_code" && !dlg.flow.url) {
    void tick();
  }
}

function stopPolling(): void {
  window.clearTimeout(dlg.timer);
  dlg.timer = 0;
}

function render(): void {
  const seconds = Math.max(0, Math.round((Date.now() - dlg.since) / 1000));
  const steps = $("el-steps");
  steps.innerHTML = stepListHTML(loginSteps(dlg.label, dlg.flow, seconds, dlg.opened));
  const ready = dlg.flow.phase === "waiting_code";
  const code = $("el-code") as HTMLInputElement;
  code.disabled = !ready;
  $("el-code-field").hidden = !ready;
  const submit = $("el-submit") as HTMLButtonElement;
  submit.textContent =
    dlg.flow.phase === "failed"
      ? t("settings.engine_login.modal.retry")
      : t("settings.engine_login.modal.submit");
  submit.disabled = dlg.busy || dlg.flow.phase === "preparing";
  if (dlg.flow.phase === "failed")
    setFormError($("el-error"), dlg.flow.error ?? t("settings.engine_login.errors.start"));
}

function setBusy(on: boolean): void {
  dlg.busy = on;
  const submit = $("el-submit") as HTMLButtonElement;
  submit.disabled = on;
  submit.setAttribute("aria-busy", String(on));
  if (on && dlg.flow.phase === "waiting_code")
    submit.textContent = t("settings.engine_login.modal.verifying");
  if (!on) render();
}

async function complete(): Promise<void> {
  const engine = dlg.engine;
  if (!engine || dlg.busy) return;
  const code = $("el-code") as HTMLInputElement;
  setFormError($("el-error"), "");
  setBusy(true);
  try {
    const login = await api.post<EngineLogin>(`${path(engine)}/code`, { code: code.value });
    code.value = "";
    dlg.engine = "";
    stopPolling();
    modal?.close(true);
    toast(connectedText(login, dlg.label), "ok");
  } catch (err) {
    code.value = "";
    if (err instanceof ApiError && err.status === 409) {
      dlg.flow = { phase: "failed", error: errText(err, t("settings.engine_login.errors.lost")) };
    } else {
      setFormError($("el-error"), errText(err, t("settings.engine_login.errors.complete")));
    }
  } finally {
    setBusy(false);
    if (dlg.engine) code.focus();
    void loadEngineLogins();
  }
}

async function cancel(engine: string): Promise<void> {
  try {
    await api.post(`${path(engine)}/cancel`);
  } catch (err) {
    toast(errText(err, t("settings.engine_login.errors.cancel")), "err");
  } finally {
    void loadEngineLogins();
  }
}

async function disconnect(engine: string): Promise<void> {
  const ok = await confirmDialog({
    title: t("settings.engine_login.confirm.title"),
    message: t("settings.engine_login.confirm.message"),
    confirmLabel: t("settings.engine_login.confirm.button"),
    danger: true,
    action: () => api.del(path(engine)),
  });
  if (!ok) return;
  toast(t("settings.engine_login.toast.disconnected"), "ok");
  void loadEngineLogins();
}

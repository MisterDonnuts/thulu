// Nuevo caso before the agent starts: what to check, where and with which test account, plus the
// cases this person left unfinished.

import { t } from "../../i18n";
import { api } from "../api";
import {
  caseRunsOn,
  envKind,
  envLabel,
  permission,
  reasonLabel,
  recordingPick,
  recordingPromptHref,
  type RecordingAgents,
} from "../evidence-view";
import type { TestCase } from "../test-cases";
import {
  getAccountRequests,
  listEnvironments,
  type AccountRequest,
  type Environment,
} from "../tests-api";
import { buttonHTML } from "../ui/button";
import { calloutHTML } from "../ui/callout";
import { confirmDialog } from "../ui/confirm";
import { attrsHTML, esc } from "../ui/dom";
import { emptyStateHTML } from "../ui/empty";
import {
  fieldControlAttrs,
  fieldHTML,
  formErrorHTML,
  setFieldError,
  setFormError,
} from "../ui/form";
import type { Mounted, TestsCtx } from "../tests/context";
import { whenShort } from "../tests/format";
import { routeURL } from "../tests/router";
import { errorText } from "../tests/view-state";
import { accountOptions, defaultAccount, type AccountOption } from "./accounts";
import { discardRecording, listOpenRecordings, startNewCase, type OpenRecording } from "./api";

export const WHAT_MAX = 4000;

const runes = (s: string): number => [...s].length;

// The test case's text as the agent reads it: title, steps, then what makes it pass.
export function prefillFrom(tc: Pick<TestCase, "title" | "steps" | "expected">): string {
  const parts = [tc.title.trim(), tc.steps.trim()];
  if (tc.expected.trim())
    parts.push(`${t("tests.new.prescreen.passes_if")}\n${tc.expected.trim()}`);
  return parts.filter(Boolean).join("\n\n");
}

const TASK_KEY = /^[A-Z][A-Z0-9]{1,9}-\d+/;

const TITLE_MAX = 60;

export interface TaskRef {
  text: string;
  // The task's title, which the line quotes; a key or a short id goes bare.
  titled: boolean;
}

// How a person names the task the case starts from: the ticket key its title leads with
// ("SHOP-9001: …", the daemon's task_key rule), else its title, else the six characters of its id
// the board shows when the title could not be read.
export function taskRef(taskId: string, title = ""): TaskRef {
  const name = title.trim();
  const key = TASK_KEY.exec(name)?.[0];
  if (key) return { text: key, titled: false };
  if (name) {
    const text = name.length > TITLE_MAX ? `${name.slice(0, TITLE_MAX - 1).trimEnd()}…` : name;
    return { text, titled: true };
  }
  return { text: taskId.slice(0, 6), titled: false };
}

// "From TC-4 of “Dark mode”." under the title of a case that starts from a task's test case.
export function fromLine(tcKey: string, ref: TaskRef): string {
  return ref.titled
    ? t("tests.new.prescreen.from_titled", { tc: tcKey, task: ref.text })
    : t("tests.new.prescreen.from", { tc: tcKey, task: ref.text });
}

// Sandboxes are out (the agent would need the whole task's branch), and so is any env the case
// could not run on.
export function pickableEnvs(envs: readonly Environment[], projectId: string): Environment[] {
  const pid = projectId === "none" ? "" : projectId;
  return envs.filter((e) => envKind(e) !== "sandbox" && caseRunsOn(pid, e));
}

export function defaultEnv(envs: readonly Environment[]): Environment | null {
  const open = envs.filter((e) => permission(e, "record").allowed);
  return open.find((e) => !e.is_production) ?? open.at(0) ?? null;
}

function agentNoteHTML(list: RecordingAgents | null): { html: string; blocked: boolean } {
  if (!list) return { html: "", blocked: false };
  const { agent, block } = recordingPick(list, "");
  const name = agent ? agent.name || agent.type : "";
  const link = (href: string, label: string) =>
    ` <a class="tnc-link" href="${esc(href)}">${esc(label)}</a>`;
  if (block === "no_agent")
    return {
      html:
        esc(t("tests.new.prescreen.no_agent")) +
        link("/agents/", t("tests.new.prescreen.go_agents")),
      blocked: true,
    };
  if (block === "no_credential")
    return {
      html:
        esc(t("tests.new.prescreen.no_credential", { name })) +
        link("/settings/#llm", t("tests.new.prescreen.go_credentials")),
      blocked: true,
    };
  if (block === "no_prompt" && agent)
    return {
      html:
        esc(t("tests.new.prescreen.no_prompt", { name })) +
        link(recordingPromptHref(agent), t("tests.new.prescreen.go_prompts")),
      blocked: true,
    };
  return { html: "", blocked: false };
}

function unfinishedHTML(list: readonly OpenRecording[], ctx: TestsCtx): string {
  if (!list.length) return "";
  const rows = list
    .map((r) => {
      const title = r.case.title || t("tests.new.prescreen.untitled");
      // Separate parts: the dots between them (and before the first) come from the CSS.
      const meta = [r.environment?.label ?? "", whenShort(r.created_at)]
        .filter(Boolean)
        .map((part) => `<span>${esc(part)}</span>`)
        .join("");
      const href = routeURL({ project: ctx.projectId, view: "new", recordingId: r.id });
      return (
        `<li class="tnc-open-row" data-rec="${esc(r.id)}">` +
        `<span class="tnc-open-text"><span class="tnc-open-title">${esc(title)}</span>` +
        (meta ? `<span class="tnc-open-meta tp-meta">${meta}</span>` : "") +
        `</span>` +
        `<span class="tnc-open-actions">` +
        `<a class="tnc-link" href="${esc(href)}">${esc(t("tests.new.prescreen.resume"))}</a>` +
        (ctx.canWrite
          ? `<button type="button" class="tnc-lnk tnc-lnk-muted" data-discard="${esc(r.id)}">${esc(t("tests.new.prescreen.discard"))}</button>`
          : "") +
        `</span></li>`
      );
    })
    .join("");
  return `<section class="tnc-open" aria-labelledby="tnc-open-h"><h2 class="tnc-h2" id="tnc-open-h">${esc(t("tests.new.prescreen.unfinished"))}</h2><ul class="tnc-open-list">${rows}</ul></section>`;
}

function envOptionsHTML(envs: readonly Environment[], selected: string): string {
  return envs
    .map((e) => {
      const p = permission(e, "record");
      const label = p.allowed ? envLabel(e) : `${envLabel(e)} · ${reasonLabel(p.reason)}`;
      return `<option${attrsHTML({ value: e.id, selected: e.id === selected, disabled: !p.allowed })}>${esc(label)}</option>`;
    })
    .join("");
}

function accountOptionsHTML(options: readonly AccountOption[], selected: string): string {
  return options
    .map(
      (o) =>
        `<option${attrsHTML({ value: o.id, selected: o.id === selected })}>${esc(o.label)}</option>`,
    )
    .join("");
}

// Older daemons may send no list at all.
interface AgentsResponse {
  agents: RecordingAgents["agents"] | null;
  auto: string;
}

interface Loaded {
  envs: Environment[];
  requests: AccountRequest[];
  agents: RecordingAgents | null;
  open: OpenRecording[];
  testCase: TestCase | null;
  taskRef: TaskRef | null;
}

async function load(ctx: TestsCtx): Promise<Loaded> {
  const pid = ctx.projectId === "none" ? "" : ctx.projectId;
  const fromTask = ctx.route.params.get("from_task") ?? "";
  const fromTC = ctx.route.params.get("from_tc") ?? "";
  const [envs, requests, agents, open, testCase, task] = await Promise.all([
    listEnvironments(pid || undefined).then((r) => r.environments),
    pid
      ? getAccountRequests(pid).then(
          (r) => r.requests,
          () => [] as AccountRequest[],
        )
      : Promise.resolve([] as AccountRequest[]),
    api.get<AgentsResponse>("/evidence/recording-agents").then(
      (r) => ({ agents: r.agents ?? [], auto: r.auto }),
      // Older daemons lack the list; the automatic pick still works.
      () => null,
    ),
    listOpenRecordings(pid).then(
      (r) => r.recordings ?? [],
      () => [] as OpenRecording[],
    ),
    fromTask && fromTC
      ? api.get<TestCase[]>(`/tasks/${encodeURIComponent(fromTask)}/test-cases`).then(
          (list) => list.find((c) => c.id === fromTC || c.key === fromTC) ?? null,
          () => null,
        )
      : Promise.resolve(null),
    fromTask && fromTC
      ? api.get<{ title?: string }>(`/tasks/${encodeURIComponent(fromTask)}`).catch(() => null)
      : Promise.resolve(null),
  ]);
  return {
    envs: pickableEnvs(envs, ctx.projectId),
    requests,
    agents,
    open,
    testCase,
    taskRef: fromTask ? taskRef(fromTask, task?.title ?? "") : null,
  };
}

export function mountPrescreen(host: HTMLElement, ctx: TestsCtx): Mounted {
  const signal = ctx.signal;
  host.innerHTML = `<div class="tnc-pre-wrap" aria-busy="true"><div class="card tnc-pre"><h1 class="tnc-h1">${esc(t("tests.new.title"))}</h1><p class="tnc-lead">${esc(t("tests.new.prescreen.lead"))}</p></div></div>`;
  let data: Loaded | null = null;
  let account: AccountOption[] = [];
  let starting = false;

  const envsHref = routeURL({ project: ctx.projectId, tab: "envs" });

  function render(d: Loaded): void {
    const wrap = host.querySelector(".tnc-pre-wrap") as HTMLElement;
    wrap.removeAttribute("aria-busy");
    const open = unfinishedHTML(d.open, ctx);
    if (!d.envs.length) {
      wrap.innerHTML =
        open +
        `<div class="card tnc-pre"><h1 class="tnc-h1">${esc(t("tests.new.title"))}</h1>` +
        emptyStateHTML({
          size: "block",
          icon: "server",
          title: t("tests.new.prescreen.no_envs.title"),
          body: t("tests.new.prescreen.no_envs.body"),
          action: { label: t("tests.new.prescreen.no_envs.action"), href: envsHref },
        }) +
        `</div>`;
      return;
    }
    const env = defaultEnv(d.envs);
    account = env ? accountOptions(env, d.requests) : [];
    const acc = account.length ? defaultAccount(account) : null;
    const tc = d.testCase;
    const from =
      tc && d.taskRef ? `<p class="tnc-from">${esc(fromLine(tc.key, d.taskRef))}</p>` : "";
    const whatAttrs = fieldControlAttrs({ for: "tnc-what", help: true, error: true });
    const what = fieldHTML({
      label: t("tests.new.prescreen.what"),
      for: "tnc-what",
      help: t("tests.new.prescreen.what_help"),
      errorId: "tnc-what-error",
      control: `<textarea${attrsHTML({ id: "tnc-what", class: "tnc-what", rows: 6, maxlength: WHAT_MAX * 2, ...whatAttrs })}>${esc(tc ? prefillFrom(tc) : "")}</textarea>`,
    });
    const envField = fieldHTML({
      label: t("tests.new.prescreen.env"),
      for: "tnc-env",
      control: `<select id="tnc-env">${envOptionsHTML(d.envs, env?.id ?? "")}</select>`,
    });
    const accField = fieldHTML({
      label: t("tests.new.prescreen.account"),
      for: "tnc-acct",
      control: `<select id="tnc-acct">${accountOptionsHTML(account, acc?.id ?? "")}</select>`,
      helpHTML: `<a class="tnc-link" href="${esc(envsHref)}">${esc(t("tests.new.prescreen.add_account"))}</a>`,
    });
    const note = agentNoteHTML(d.agents);
    const blockedByRole = !ctx.canWrite;
    wrap.innerHTML =
      open +
      `<form class="card tnc-pre" novalidate>` +
      `<h1 class="tnc-h1">${esc(t("tests.new.title"))}</h1>` +
      `<p class="tnc-lead">${esc(t("tests.new.prescreen.lead"))}</p>${from}` +
      what +
      `<div class="tnc-two">${envField}${accField}</div>` +
      `<p class="tnc-warn" data-prod-warn hidden>${esc(t("tests.new.prescreen.prod_warning"))}</p>` +
      (note.html ? `<p class="tnc-agent-note" role="note">${note.html}</p>` : "") +
      (blockedByRole ? calloutHTML({ tone: "info", body: t("tests.new.prescreen.viewer") }) : "") +
      formErrorHTML({ id: "tnc-pre-error" }) +
      `<div class="tnc-go">` +
      buttonHTML({
        label: t("tests.new.prescreen.start"),
        variant: "primary",
        type: "submit",
        id: "tnc-start",
        disabled: note.blocked || blockedByRole || !env,
      }) +
      `</div></form>`;
    syncEnv();
  }

  function selected(): Environment | null {
    const id = host.querySelector<HTMLSelectElement>("#tnc-env")?.value ?? "";
    return data?.envs.find((e) => e.id === id) ?? null;
  }

  function syncEnv(): void {
    const env = selected();
    const warn = host.querySelector<HTMLElement>("[data-prod-warn]");
    if (warn) warn.hidden = !env?.is_production;
  }

  function changeEnv(): void {
    const env = selected();
    const select = host.querySelector<HTMLSelectElement>("#tnc-acct");
    if (!env || !select || !data) return;
    account = accountOptions(env, data.requests);
    select.innerHTML = accountOptionsHTML(account, defaultAccount(account).id);
    syncEnv();
  }

  async function start(): Promise<void> {
    if (starting || !data) return;
    const form = host.querySelector("form.tnc-pre") as HTMLFormElement;
    const area = host.querySelector("#tnc-what") as HTMLTextAreaElement;
    const errBox = host.querySelector("#tnc-pre-error") as HTMLElement;
    const btn = host.querySelector("#tnc-start") as HTMLButtonElement;
    const text = area.value.trim();
    setFormError(errBox, "");
    if (!text) {
      setFieldError(area, t("tests.new.prescreen.what_required"), { focus: true });
      return;
    }
    if (runes(text) > WHAT_MAX) {
      setFieldError(
        area,
        t("tests.new.prescreen.what_too_long", { count: runes(text), max: WHAT_MAX }),
        {
          focus: true,
        },
      );
      return;
    }
    setFieldError(area, "");
    const env = selected();
    if (!env) return;
    const accId = host.querySelector<HTMLSelectElement>("#tnc-acct")?.value ?? "";
    const acc = account.find((a) => a.id === accId);
    const fromTask = ctx.route.params.get("from_task") ?? "";
    const tc = data.testCase;
    const feature = ctx.route.params.get("feature") ?? "";
    starting = true;
    btn.disabled = true;
    btn.textContent = t("tests.new.prescreen.starting");
    form.setAttribute("aria-busy", "true");
    try {
      const res = await startNewCase({
        project_id: ctx.projectId === "none" ? "" : ctx.projectId,
        environment_id: env.id,
        what: text,
        account: acc?.secrets.length ? { label: acc.label, secrets: acc.secrets } : null,
        ...(tc && fromTask ? { from: { task_id: fromTask, test_case_id: tc.id } } : {}),
        ...(feature ? { feature_id: feature } : {}),
      });
      if (signal.aborted) return;
      ctx.go({ view: "new", recordingId: res.recording.id }, { replace: true });
    } catch (err) {
      if (signal.aborted) return;
      starting = false;
      btn.disabled = false;
      btn.textContent = t("tests.new.prescreen.start");
      form.removeAttribute("aria-busy");
      setFormError(errBox, errorText(err));
    }
  }

  async function discard(id: string): Promise<void> {
    const ok = await confirmDialog({
      title: t("tests.new.confirm.title"),
      message: t("tests.new.confirm.message"),
      confirmLabel: t("tests.new.confirm.discard"),
      cancelLabel: t("tests.common.cancel"),
      danger: true,
      action: () => discardRecording(id),
    });
    if (!ok || signal.aborted || !data) return;
    data.open = data.open.filter((r) => r.id !== id);
    const row = host.querySelector(`[data-rec="${CSS.escape(id)}"]`);
    const list = row?.parentElement;
    row?.remove();
    if (list && !list.children.length) list.closest(".tnc-open")?.remove();
  }

  host.addEventListener(
    "submit",
    (e) => {
      e.preventDefault();
      void start();
    },
    { signal },
  );
  host.addEventListener(
    "change",
    (e) => {
      if ((e.target as HTMLElement).id === "tnc-env") changeEnv();
    },
    { signal },
  );
  host.addEventListener(
    "click",
    (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-discard]");
      if (b) void discard(b.dataset.discard ?? "");
    },
    { signal },
  );

  void load(ctx).then(
    (d) => {
      if (signal.aborted) return;
      data = d;
      render(d);
    },
    (err) => {
      if (signal.aborted) return;
      const wrap = host.querySelector<HTMLElement>(".tnc-pre-wrap");
      if (!wrap) return;
      wrap.removeAttribute("aria-busy");
      wrap.innerHTML = `<div class="card tnc-pre">${emptyStateHTML({
        size: "block",
        tone: "danger",
        icon: "alert",
        title: t("tests.common.load_error"),
        body: errorText(err),
      })}</div>`;
    },
  );

  return {
    destroy() {
      // ctx.signal aborts on unmount and drops every listener above.
    },
    isDirty: () => false,
  };
}

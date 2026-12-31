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
  listFeatures,
  type AccountRequest,
  type Environment,
  type Feature,
} from "../tests-api";
import { buttonHTML } from "../ui/button";
import { calloutHTML } from "../ui/callout";
import { confirmDialog } from "../ui/confirm";
import { selectHTML } from "../ui/control";
import { esc } from "../ui/dom";
import { emptyStateHTML } from "../ui/empty";
import { formErrorHTML, setFieldError, setFormError } from "../ui/form";
import { icoSvg } from "../ui/icon";
import { listRowsHTML, type ListRowOptions } from "../ui/list-row";
import { noteHTML } from "../ui/note";
import { pageHeadHTML } from "../ui/page-head";
import { panelHTML } from "../ui/panel";
import { talkBoxHTML } from "../ui/talk-box";
import type { Mounted, TestsCtx } from "../tests/context";
import { whenShort } from "../tests/format";
import { routeURL } from "../tests/router";
import { errorText } from "../tests/view-state";
import { openAccountModal } from "../test-accounts";
import { accountOptions, defaultAccount, linkedOptionId, type AccountOption } from "./accounts";
import { discardRecording, listOpenRecordings, startNewCase, type OpenRecording } from "./api";
import {
  executorIcon,
  executorName,
  executorProblem,
  firstCrew,
  isSame,
  loadCrewPref,
  loadExecutors,
  loadTesters,
  rememberCrew,
  saveCrewPref,
  type Crew,
  type CrewPref,
  type ExecutorChoices,
} from "./crew";
import { bindExecutor, crewHTML, paintKeepingFocus } from "./crew-picker";

export const WHAT_MAX = 4000;

const IDEAS_MAX = 2;
const NEW_ACCOUNT = "__new__";

const runes = (s: string): number => [...s].length;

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
  titled: boolean;
}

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

export function fromLine(tcKey: string, ref: TaskRef): string {
  return ref.titled
    ? t("tests.new.prescreen.from_titled", { tc: tcKey, task: ref.text })
    : t("tests.new.prescreen.from", { tc: tcKey, task: ref.text });
}

export function pickableEnvs(envs: readonly Environment[], projectId: string): Environment[] {
  const pid = projectId === "none" ? "" : projectId;
  return envs.filter((e) => envKind(e) !== "sandbox" && caseRunsOn(pid, e));
}

export function defaultEnv(envs: readonly Environment[]): Environment | null {
  const open = envs.filter((e) => permission(e, "record").allowed);
  return open.find((e) => !e.is_production) ?? open.at(0) ?? null;
}

function agentNoteHTML(
  list: RecordingAgents | null,
  crew: Crew | null,
): { html: string; blocked: boolean } {
  if (!list) return { html: "", blocked: false };
  const picked = list.agents.find((a) => a.name === crew?.agent)?.type ?? "";
  const { agent, block } = recordingPick(list, picked);
  const name = agent ? agent.name || agent.type : "";
  const link = (href: string, label: string) => ` <a href="${esc(href)}">${esc(label)}</a>`;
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

function unfinishedRows(list: readonly OpenRecording[], ctx: TestsCtx): ListRowOptions[] {
  return list.map((r) => {
    const title = r.case.title || t("tests.new.prescreen.untitled");
    return {
      attrs: { "data-rec": r.id },
      size: "sm",
      leadHTML: icoSvg("refresh"),
      title: t("tests.new.prescreen.resume_title", { title }),
      titleHref: routeURL({ project: ctx.projectId, view: "new", recordingId: r.id }),
      aside: [r.environment?.label ?? "", whenShort(r.created_at)].filter(Boolean).join(", "),
      actions: ctx.canWrite
        ? [
            {
              iconOnly: true,
              icon: "x",
              variant: "ghost",
              label: t("tests.new.prescreen.discard"),
              attrs: { "data-discard": r.id },
            },
          ]
        : [],
    };
  });
}

function ideaRows(features: readonly Feature[]): ListRowOptions[] {
  return features
    .filter((f) => f.cases === 0)
    .slice(0, IDEAS_MAX)
    .map((f) => {
      const text = t("tests.new.prescreen.idea", { feature: f.name });
      return {
        size: "sm",
        leadHTML: icoSvg("plus"),
        title: text,
        titleAction: true,
        titleAttrs: { "data-idea": text, "data-feature": f.id },
        aside: t("tests.new.prescreen.idea_hint"),
      };
    });
}

const startsHTML = (rows: ListRowOptions[]): string =>
  rows.length ? listRowsHTML(rows, { as: "ul", cls: "tnc-starts" }) : "";

function envSelectHTML(envs: readonly Environment[], value: string): string {
  return selectHTML({
    size: "sm",
    value,
    options: envs.map((e) => {
      const p = permission(e, "record");
      return {
        value: e.id,
        label: p.allowed ? envLabel(e) : `${envLabel(e)} · ${reasonLabel(p.reason)}`,
        disabled: !p.allowed,
      };
    }),
    attrs: { id: "tnc-env", "aria-label": t("tests.new.prescreen.env") },
  });
}

function accountSelectHTML(
  accounts: readonly AccountOption[],
  value: string,
  canAdd: boolean,
): string {
  const options = accounts.map((o) => ({ value: o.id, label: o.label }));
  if (canAdd) options.push({ value: NEW_ACCOUNT, label: t("tests.new.prescreen.other_account") });
  return selectHTML({
    size: "sm",
    value,
    options,
    attrs: { id: "tnc-acct", "aria-label": t("tests.new.prescreen.account") },
  });
}

function crewButtonHTML(crew: Crew, choices: ExecutorChoices | null, open: boolean): string {
  const e = crew.executor;
  const executor = executorName(e, choices);
  const label = executor
    ? t("tests.crew.button_with", { tester: crew.agent, executor })
    : t("tests.crew.button", { tester: crew.agent });
  const second = isSame(e) ? "" : `${icoSvg(executorIcon(e))}<span>${esc(executor)}</span>`;
  return buttonHTML({
    label: crew.agent,
    icon: "bot",
    variant: "ghost",
    trailingHTML: second + icoSvg("chevron-down", { size: "sm" }),
    attrs: {
      "data-crew-open": "",
      "aria-haspopup": "dialog",
      "aria-expanded": String(open),
      "aria-label": label,
    },
  });
}

interface Loaded {
  envs: Environment[];
  requests: AccountRequest[];
  agents: RecordingAgents | null;
  open: OpenRecording[];
  testCase: TestCase | null;
  taskRef: TaskRef | null;
  features: Feature[];
  pref: CrewPref;
}

async function load(ctx: TestsCtx): Promise<Loaded> {
  const pid = ctx.projectId === "none" ? "" : ctx.projectId;
  const fromTask = ctx.route.params.get("from_task") ?? "";
  const fromTC = ctx.route.params.get("from_tc") ?? "";
  const [envs, requests, agents, open, testCase, task, features, pref] = await Promise.all([
    listEnvironments(pid || undefined).then((r) => r.environments),
    pid
      ? getAccountRequests(pid).then(
          (r) => r.requests,
          () => [] as AccountRequest[],
        )
      : Promise.resolve([] as AccountRequest[]),
    loadTesters().catch(() => null),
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
    pid
      ? listFeatures(pid).then(
          (r) => r.features,
          () => [] as Feature[],
        )
      : Promise.resolve([] as Feature[]),
    loadCrewPref(),
  ]);
  return {
    envs: pickableEnvs(envs, ctx.projectId),
    requests,
    agents,
    open,
    testCase,
    taskRef: fromTask ? taskRef(fromTask, task?.title ?? "") : null,
    features,
    pref,
  };
}

export function mountPrescreen(host: HTMLElement, ctx: TestsCtx): Mounted {
  const signal = ctx.signal;
  const hello = (subtitle?: string): string =>
    pageHeadHTML({ hero: true, title: t("tests.new.prescreen.hello"), subtitle });
  host.innerHTML = `<div class="tnc-pre-wrap" aria-busy="true">${hello()}</div>`;
  let data: Loaded | null = null;
  let account: AccountOption[] = [];
  let starting = false;
  let crew: Crew | null = null;
  let choices: ExecutorChoices | null = null;
  let choicesFor = "";
  let accountId = "";
  let feature = ctx.route.params.get("feature") ?? "";

  const projectKey = ctx.projectId;
  const envsHref = routeURL({ project: ctx.projectId, tab: "envs" });

  function render(d: Loaded): void {
    const wrap = host.querySelector(".tnc-pre-wrap") as HTMLElement;
    wrap.removeAttribute("aria-busy");
    const open = unfinishedRows(d.open, ctx);
    if (!d.envs.length) {
      wrap.innerHTML =
        hello() +
        emptyStateHTML({
          size: "block",
          icon: "server",
          title: t("tests.new.prescreen.no_envs.title"),
          body: t("tests.new.prescreen.no_envs.body"),
          action: { label: t("tests.new.prescreen.no_envs.action"), href: envsHref },
        }) +
        startsHTML(open);
      return;
    }
    const env = defaultEnv(d.envs);
    account = env ? accountOptions(env, d.requests) : [];
    const acc = account.length ? defaultAccount(account) : null;
    accountId = acc?.id ?? "";
    const tc = d.testCase;
    const words = (text: string) => noteHTML({ tag: "span", text });
    const box = talkBoxHTML({
      cls: "tnc-ask",
      text: {
        id: "tnc-what",
        label: t("tests.new.prescreen.what"),
        placeholder: t("tests.new.prescreen.what_ph"),
        value: tc ? prefillFrom(tc) : "",
        attrs: { maxlength: WHAT_MAX * 2, "aria-describedby": "tnc-what-error" },
      },
      leadHTML:
        `<div class="tnc-words">${words(t("tests.new.prescreen.in"))}` +
        envSelectHTML(d.envs, env?.id ?? "") +
        words(t("tests.new.prescreen.with")) +
        `${accountSelectHTML(account, accountId, ctx.canWrite)}</div>`,
      trailHTML: `<div class="tnc-crew-slot" data-crew-slot></div>`,
      send: { id: "tnc-start", label: t("tests.new.prescreen.start") },
      floatHTML: panelHTML({
        tag: "div",
        raised: true,
        cls: "tnc-crew",
        attrs: {
          "data-crew": "",
          role: "dialog",
          "aria-label": t("tests.crew.dialog"),
          hidden: true,
        },
      }),
    });
    wrap.innerHTML =
      hello(tc && d.taskRef ? fromLine(tc.key, d.taskRef) : undefined) +
      `<div class="field">${box}<p class="field-error" id="tnc-what-error" hidden></p></div>` +
      noteHTML({
        tone: "warn",
        text: t("tests.new.prescreen.prod_warning"),
        attrs: { "data-prod-warn": "", hidden: true },
      }) +
      noteHTML({ tone: "warn", attrs: { "data-agent-note": "", role: "note", hidden: true } }) +
      (ctx.canWrite ? "" : calloutHTML({ tone: "info", body: t("tests.new.prescreen.viewer") })) +
      formErrorHTML({ id: "tnc-pre-error" }) +
      startsHTML([...open, ...(tc || !ctx.canWrite ? [] : ideaRows(d.features))]);
    const panel = host.querySelector<HTMLElement>("[data-crew]");
    if (panel)
      bindExecutor(
        panel,
        {
          executor: () => crew?.executor ?? {},
          choices: () => choices,
          pick: (e) => {
            if (!crew) return;
            crew = { ...crew, executor: e };
            paintCrew();
          },
        },
        signal,
      );
    syncEnv();
    paintCrew();
    fetchChoices();
    if (ctx.canWrite && !tc) host.querySelector<HTMLElement>("#tnc-what")?.focus();
  }

  function paintCrew(): void {
    const slot = host.querySelector<HTMLElement>("[data-crew-slot]");
    const panel = host.querySelector<HTMLElement>("[data-crew]");
    if (!slot || !panel || !data) return;
    slot.innerHTML = crew ? crewButtonHTML(crew, choices, !panel.hidden) : "";
    const body = panel.querySelector<HTMLElement>(".panel-body");
    if (crew && body && !panel.hidden)
      paintKeepingFocus(body, crewHTML(crew, data.agents?.agents ?? [], choices));
    const note = agentNoteHTML(data.agents, crew);
    const problem = note.html || esc(crew ? executorProblem(choices, crew.executor) : "");
    const el = host.querySelector<HTMLElement>("[data-agent-note]");
    if (el) {
      el.innerHTML = problem;
      el.hidden = !problem;
    }
    const go = host.querySelector<HTMLButtonElement>("#tnc-start");
    if (go) go.disabled = starting || Boolean(problem) || !ctx.canWrite || !selected();
  }

  function toggleCrew(on: boolean): void {
    const panel = host.querySelector<HTMLElement>("[data-crew]");
    if (!panel || panel.hidden === !on) return;
    panel.hidden = !on;
    paintCrew();
    if (on) panel.querySelector<HTMLElement>("input:checked")?.focus();
  }

  function fetchChoices(): void {
    const agent = crew?.agent ?? "";
    if (!agent || agent === choicesFor) return;
    choicesFor = agent;
    choices = null;
    loadExecutors(agent).then(
      (c) => {
        if (signal.aborted || choicesFor !== agent) return;
        choices = c;
        paintCrew();
      },
      () => {
        if (signal.aborted || choicesFor !== agent) return;
        choicesFor = "";
        ctx.toast(t("tests.crew.load_failed"), "err");
      },
    );
  }

  function pickTester(name: string): void {
    const a = data?.agents?.agents.find((x) => (x.name || x.type) === name);
    if (!a || !crew || crew.agent === name) return;
    crew = { ...crew, agent: name };
    fetchChoices();
    paintCrew();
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

  function changeEnv(pick?: string): void {
    const env = selected();
    const select = host.querySelector<HTMLSelectElement>("#tnc-acct");
    if (!env || !select || !data) return;
    account = accountOptions(env, data.requests);
    const want = pick && account.some((a) => a.id === pick) ? pick : defaultAccount(account).id;
    select.outerHTML = accountSelectHTML(account, want, ctx.canWrite);
    accountId = want;
    syncEnv();
    paintCrew();
  }

  function newAccount(): void {
    if (!data) return;
    const env = selected();
    openAccountModal({
      envs: data.envs,
      preselect: env ? [env.id] : [],
      canWrite: ctx.canWrite,
      toast: (msg) => ctx.toast(msg),
      onSaved: (saved) => {
        const pid = ctx.projectId === "none" ? "" : ctx.projectId;
        void listEnvironments(pid || undefined).then(
          (r) => {
            if (signal.aborted || !data) return;
            data.envs = pickableEnvs(r.environments, ctx.projectId);
            changeEnv(saved ? linkedOptionId(saved.id) : undefined);
          },
          () => undefined,
        );
      },
    });
  }

  async function start(): Promise<void> {
    if (starting || !data) return;
    const form = host.querySelector("form.tnc-ask") as HTMLFormElement;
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
    const acc = account.find((a) => a.id === accountId);
    const fromTask = ctx.route.params.get("from_task") ?? "";
    const tc = data.testCase;
    starting = true;
    btn.disabled = true;
    btn.setAttribute("aria-label", t("tests.new.prescreen.starting"));
    toggleCrew(false);
    form.setAttribute("aria-busy", "true");
    try {
      const res = await startNewCase({
        project_id: ctx.projectId === "none" ? "" : ctx.projectId,
        environment_id: env.id,
        what: text,
        account: acc?.secrets.length ? { label: acc.label, secrets: acc.secrets } : null,
        ...(tc && fromTask ? { from: { task_id: fromTask, test_case_id: tc.id } } : {}),
        ...(feature ? { feature_id: feature } : {}),
        ...(crew ? { agent: crew.agent, executor: crew.executor } : {}),
      });
      if (crew) void saveCrewPref(rememberCrew(data.pref, projectKey, crew));
      if (signal.aborted) return;
      ctx.go({ view: "new", recordingId: res.recording.id }, { replace: true });
    } catch (err) {
      if (signal.aborted) return;
      starting = false;
      btn.disabled = false;
      btn.setAttribute("aria-label", t("tests.new.prescreen.start"));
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
    if (list && !list.children.length) list.remove();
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
      const target = e.target as HTMLInputElement;
      if (target.dataset.tester) pickTester(target.dataset.tester);
      if (target.id === "tnc-env") changeEnv();
      if (target.id !== "tnc-acct") return;
      if (target.value !== NEW_ACCOUNT) {
        accountId = target.value;
        return;
      }
      target.value = accountId;
      newAccount();
    },
    { signal },
  );
  host.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      const panel = host.querySelector<HTMLElement>("[data-crew]");
      if (el.closest("[data-crew-open]")) {
        toggleCrew(panel?.hidden ?? false);
        return;
      }
      const idea = el.closest<HTMLElement>("[data-idea]");
      if (idea) takeIdea(idea.dataset.idea ?? "", idea.dataset.feature ?? "");
      const b = el.closest<HTMLElement>("[data-discard]");
      if (b) void discard(b.dataset.discard ?? "");
    },
    { signal },
  );

  document.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      if (el.isConnected && !el.closest("[data-crew],[data-crew-open]")) toggleCrew(false);
    },
    { signal },
  );
  host.addEventListener(
    "keydown",
    (e) => {
      const panel = host.querySelector<HTMLElement>("[data-crew]");
      if (e.key === "Escape" && panel && !panel.hidden) {
        e.stopPropagation();
        toggleCrew(false);
        host.querySelector<HTMLElement>("[data-crew-open]")?.focus();
        return;
      }
      const area = (e.target as HTMLElement).id === "tnc-what";
      if (area && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void start();
      }
    },
    { signal },
  );

  function takeIdea(text: string, featureId: string): void {
    const area = host.querySelector<HTMLTextAreaElement>("#tnc-what");
    if (!area) return;
    area.value = text;
    feature = featureId;
    area.focus();
    area.setSelectionRange(text.length, text.length);
  }

  void load(ctx).then(
    (d) => {
      if (signal.aborted) return;
      data = d;
      crew = d.agents ? firstCrew(d.agents.agents, d.agents.auto, d.pref, projectKey) : null;
      render(d);
    },
    (err) => {
      if (signal.aborted) return;
      const wrap = host.querySelector<HTMLElement>(".tnc-pre-wrap");
      if (!wrap) return;
      wrap.removeAttribute("aria-busy");
      wrap.innerHTML =
        hello() +
        emptyStateHTML({
          size: "block",
          tone: "danger",
          icon: "alert",
          title: t("tests.common.load_error"),
          body: errorText(err),
        });
    },
  );

  return {
    destroy: () => undefined,
    isDirty: () => false,
  };
}

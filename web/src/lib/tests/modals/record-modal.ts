import { t } from "../../../i18n";
import { api } from "../../api";
import { sandboxReasonHTML } from "../../evidence-html";
import {
  caseRunsOn,
  envLabel,
  envKind,
  isRecorded,
  listOf,
  permission,
  reasonLabel,
  recordingAgentLabel,
  recordingPick,
  recordingPromptHref,
  type RecordingAgents,
} from "../../evidence-view";
import { listEnvironments, type Case, type Environment } from "../../tests-api";
import { buttonHTML } from "../../ui/button";
import { checkHTML } from "../../ui/check";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { clearFormErrors, setFormError } from "../../ui/form";
import { noteHTML } from "../../ui/note";
import { bindModal } from "../../modal";
import type { TestsCtx } from "../context";
import { routeURL } from "../router";
import { errorText } from "../view-state";

interface RecordBinding {
  modal: ReturnType<typeof bindModal>;
  c: Case | null;
  envs: Environment[];
  agents: RecordingAgents | null;
  envsOK: boolean;
  ctx: TestsCtx | null;
  openCtl: AbortController | null;
}

const bound = new WeakMap<HTMLElement, RecordBinding>();

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

export function recordEnvOptionsHTML(
  envs: Environment[],
  canAdmin: boolean,
  addHref: string,
): string {
  if (!envs.length) {
    return emptyStateHTML({
      size: "sm",
      dashed: true,
      body: t("evidence.pickers.no_envs"),
      actionHTML: buttonHTML({ label: t("evidence.envs.new"), href: addHref, size: "sm" }),
    });
  }
  const usable = envs.filter((env) => permission(env, "record").allowed);
  const pick = (usable.find((e) => !e.is_production) ?? usable.at(0))?.id ?? "";
  return envs
    .map((env) => {
      const p = permission(env, "record");
      const card = checkHTML({
        type: "radio",
        card: true,
        name: "rec-env",
        value: env.id,
        checked: env.id === pick,
        disabled: !p.allowed,
        reason: p.allowed ? undefined : reasonLabel(p.reason),
        labelHTML: esc(envLabel(env)),
        hintHTML: noteHTML({
          text: env.base_url || t("evidence.envs.no_url"),
          tag: "span",
          tone: "neutral",
          mono: true,
        }),
      });
      const why =
        !p.allowed && envKind(env) === "sandbox" && env.sandbox
          ? sandboxReasonHTML(p.reason, env.sandbox.init_script_url, canAdmin)
          : "";
      return why ? `<div class="tests-env-option">${card}${why}</div>` : card;
    })
    .join("");
}

function sync(b: RecordBinding): void {
  const note = $("rec-agent-note");
  const start = $<HTMLButtonElement>("rec-start");
  const select = $<HTMLSelectElement>("rec-agent");
  if (!b.agents) {
    note.hidden = true;
    start.disabled = !b.envsOK;
    return;
  }
  const { agent, block } = recordingPick(b.agents, select.value);
  const name = agent ? agent.name || agent.type : "";
  const link = (href: string, label: string) => ` <a href="${esc(href)}">${esc(label)}</a>`;
  let html = "";
  if (block === "no_agent")
    html = esc(t("evidence.record.no_agent")) + link("/agents/", t("evidence.record.go_agents"));
  else if (block === "no_credential")
    html =
      esc(t("evidence.record.no_credential", { name })) +
      link("/settings/#llm", t("evidence.record.go_credentials"));
  else if (block === "no_prompt" && agent)
    html =
      esc(t("evidence.record.no_prompt", { name })) +
      link(recordingPromptHref(agent), t("evidence.record.go_prompts"));
  else if (!select.value) html = esc(t("evidence.record.auto_picks", { name }));
  note.hidden = html === "";
  note.dataset.tone = block ? "danger" : "neutral";
  note.innerHTML = html;
  start.disabled = !b.envsOK || block !== "";
}

async function loadAgents(b: RecordBinding): Promise<void> {
  b.agents = null;
  const select = $<HTMLSelectElement>("rec-agent");
  try {
    const r = await api.get<RecordingAgents>("/evidence/recording-agents");
    b.agents = { agents: listOf(r, "agents"), auto: r.auto };
  } catch {
    b.agents = null;
    sync(b);
    return;
  }
  const keep = select.value;
  while (select.options.length > 1) select.remove(1);
  for (const a of b.agents.agents) select.add(new Option(recordingAgentLabel(a), a.type));
  select.value = b.agents.agents.some((a) => a.type === keep) ? keep : "";
  sync(b);
}

async function start(b: RecordBinding): Promise<void> {
  const c = b.c;
  const env =
    document.querySelector<HTMLInputElement>('input[name="rec-env"]:checked')?.value ?? "";
  if (!c || !env) return;
  const btn = $<HTMLButtonElement>("rec-start");
  const was = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = t("evidence.record.starting");
  setFormError($("rec-error"), "");
  try {
    const body: Record<string, string> = { environment_id: env };
    const agent = $<HTMLSelectElement>("rec-agent").value;
    if (agent) body.agent_type = agent;
    const r = await api.post<{ chat_id?: string }>(
      `/evidence/cases/${encodeURIComponent(c.key)}/record`,
      body,
    );
    b.modal.close(true);
    const name = b.envs.find((e) => e.id === env);
    b.ctx?.toast(
      t("evidence.record.started", { key: c.key, env: name ? envLabel(name) : "" }),
      "ok",
    );
    if (r.chat_id)
      document.dispatchEvent(new CustomEvent("octopus:open-chat", { detail: { id: r.chat_id } }));
  } catch (err) {
    setFormError($("rec-error"), errorText(err));
  } finally {
    btn.innerHTML = was;
    sync(b);
  }
}

function binding(overlay: HTMLElement): RecordBinding {
  const known = bound.get(overlay);
  if (known) return known;
  const b: RecordBinding = {
    modal: bindModal(overlay, {
      onClose: () => {
        b.openCtl?.abort();
        b.openCtl = null;
      },
    }),
    c: null,
    envs: [],
    agents: null,
    envsOK: false,
    ctx: null,
    openCtl: null,
  };
  $("rec-agent").addEventListener("change", () => sync(b));
  $("rec-start").addEventListener("click", () => void start(b));
  bound.set(overlay, b);
  return b;
}

export function openRecordModal(c: Case, ctx: TestsCtx): void {
  const overlay = document.getElementById("record-modal");
  if (!overlay) return;
  const b = binding(overlay);
  b.openCtl?.abort();
  const ctl = new AbortController();
  b.openCtl = ctl;
  b.c = c;
  b.ctx = ctx;
  ctx.signal.addEventListener("abort", () => b.modal.close(true), {
    once: true,
    signal: ctl.signal,
  });
  const again = isRecorded(c);
  $("record-modal-title").textContent = again ? t("tests.case.record") : t("evidence.record.title");
  $("rec-lead").textContent = again
    ? t("evidence.record.lead_again", { key: c.key, title: c.title })
    : t("evidence.record.lead", { key: c.key, title: c.title });
  $("rec-envs").innerHTML = "";
  clearFormErrors(overlay);
  setFormError($("rec-error"), "");
  b.envsOK = false;
  sync(b);
  b.modal.open();
  const addHref = routeURL({ project: ctx.projectId, tab: "envs" });
  listEnvironments(c.project_id || undefined).then(
    (res) => {
      if (ctl.signal.aborted) return;
      b.envs = res.environments.filter(
        (env) => envKind(env) !== "sandbox" && caseRunsOn(c.project_id, env),
      );
      $("rec-envs").innerHTML = recordEnvOptionsHTML(b.envs, ctx.canAdmin, addHref);
      b.envsOK = b.envs.some((env) => permission(env, "record").allowed);
      sync(b);
      focusPicked(overlay);
    },
    (err: unknown) => {
      if (!ctl.signal.aborted) setFormError($("rec-error"), errorText(err));
    },
  );
  void loadAgents(b);
}

function focusPicked(overlay: HTMLElement): void {
  const active = document.activeElement;
  if (active && overlay.contains(active) && !active.matches(".modal, .drawer")) return;
  overlay.querySelector<HTMLInputElement>('input[name="rec-env"]:checked')?.focus();
}

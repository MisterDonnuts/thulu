import { locale, t } from "../i18n";
import { fmtClock } from "./time";
import { avatarHTML, avatarHue, type AvatarOptions } from "./ui/avatar";
import { badgeHTML, dotHTML, type BadgeTone } from "./ui/badge";
import { buttonHTML } from "./ui/button";
import { calloutHTML } from "./ui/callout";
import { mdHTML, messageHTML } from "./ui/conversation";
import { disclosureHTML } from "./ui/disclosure";
import { esc, type Attrs } from "./ui/dom";
import { icoSvg } from "./ui/icon";
import { listRowHTML, rowGroupBoxedHTML } from "./ui/list-row";
import { noteHTML, type NoteTone } from "./ui/note";
import { skeletonHTML } from "./ui/skeleton";
import { tagHTML } from "./ui/tag";

export type ChatToolKind = "cmd" | "thulu" | "mcp" | "read" | "edit" | "sub";

export interface ChatToolInfo {
  kind: ChatToolKind;
  label: string;
  text: string;
  mono: boolean;
  icon: string;
}

export interface ChatToolCall {
  name: string;
  hint?: string;
}

const THULU_TOOL_KEYS: Record<string, string> = {
  task_get: "chat.tools.thulu.task_get",
  tasks_list: "chat.tools.thulu.tasks_list",
  board_tasks_list: "chat.tools.thulu.board_tasks_list",
  board_current: "chat.tools.thulu.board_current",
  task_create: "chat.tools.thulu.task_create",
  task_create_on_board: "chat.tools.thulu.task_create",
  subtask_create: "chat.tools.thulu.subtask_create",
  task_clone: "chat.tools.thulu.task_clone",
  task_update: "chat.tools.thulu.task_update",
  task_move_to_board: "chat.tools.thulu.task_move_to_board",
  tasks_move_batch: "chat.tools.thulu.task_move_to_board",
  task_add_dependency: "chat.tools.thulu.task_add_dependency",
  task_add_comment: "chat.tools.thulu.task_add_comment",
  task_attach: "chat.tools.thulu.task_attach",
  task_attachments: "chat.tools.thulu.task_attachments",
  task_sections_get: "chat.tools.thulu.task_sections_get",
  task_delete: "chat.tools.thulu.task_delete",
  task_relaunch: "chat.tools.thulu.task_relaunch",
  project_list: "chat.tools.thulu.project_list",
  skills_list: "chat.tools.thulu.skills_list",
  agent_type_get_settings: "chat.tools.thulu.agent_settings",
};

const THULU_SERVER = "octopus-api";

function mcpParts(name: string): { server: string; tool: string } | null {
  const m = name.match(/^mcp__(.+?)__(.+)$/);
  if (m) return { server: m[1], tool: m[2] };
  for (const sep of [".", "_"]) {
    if (name.startsWith(THULU_SERVER + sep))
      return { server: THULU_SERVER, tool: name.slice(THULU_SERVER.length + 1) };
  }
  return null;
}

export function chatToolInfo(name: string, hint = ""): ChatToolInfo {
  const mcp = mcpParts(name);
  if (mcp) {
    if (mcp.server === THULU_SERVER) {
      const key = THULU_TOOL_KEYS[mcp.tool];
      return {
        kind: "thulu",
        label: t("chat.tools.thulu_label"),
        text: key ? t(key) : mcp.tool,
        mono: false,
        icon: "board",
      };
    }
    return { kind: "mcp", label: mcp.server, text: mcp.tool, mono: false, icon: "zap" };
  }
  if (/^(bash|shell)$/i.test(name))
    return {
      kind: "cmd",
      // i18n-ignore the tool's own name, the same in every language
      label: "Bash",
      text: hint.replace(/^cd\s+\S+\s*(;|&&)\s*/, ""),
      mono: true,
      icon: "terminal",
    };
  if (/^(read|grep|glob|ls|webfetch|websearch)$/i.test(name))
    return { kind: "read", label: name, text: hint, mono: true, icon: "file" };
  if (/^(edit|write|multiedit|notebookedit|apply_patch)$/i.test(name))
    return { kind: "edit", label: name, text: hint, mono: true, icon: "edit" };
  if (/^(task|agent)$/i.test(name))
    return { kind: "sub", label: t("chat.tools.subagent"), text: hint, mono: false, icon: "bot" };
  return { kind: "mcp", label: name, text: hint, mono: true, icon: "zap" };
}

const KIND_ORDER: ChatToolKind[] = ["cmd", "thulu", "mcp", "read", "edit", "sub"];
const KIND_KEYS: Record<ChatToolKind, string> = {
  cmd: "chat.steps.kinds.cmd",
  thulu: "chat.steps.kinds.thulu",
  mcp: "chat.steps.kinds.mcp",
  read: "chat.steps.kinds.read",
  edit: "chat.steps.kinds.edit",
  sub: "chat.steps.kinds.sub",
};

export function chatToolSummary(tools: readonly ChatToolCall[]): string {
  const count: Partial<Record<ChatToolKind, number>> = {};
  for (const call of tools) {
    const k = chatToolInfo(call.name, call.hint).kind;
    count[k] = (count[k] ?? 0) + 1;
  }
  return KIND_ORDER.filter((k) => count[k])
    .map((k) => t(KIND_KEYS[k], { count: count[k] ?? 0 }))
    .join(", ");
}

export function chatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t("chat.duration.seconds", { s });
  return t("chat.duration.minutes", { m: Math.floor(s / 60), s: String(s % 60).padStart(2, "0") });
}

export function chatEl(html: string): HTMLElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return tpl.content.firstElementChild as HTMLElement;
}

export function chatClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

export function chatWhen(iso: string, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  const time = fmtClock(iso);
  if (d.toDateString() === now.toDateString()) return time;
  return d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" }) + " " + time;
}

export function chatAvatar(name: string, pulse = false): AvatarOptions {
  return {
    kind: "agent",
    name: name || "?",
    letters: true,
    shape: "square",
    hue: avatarHue(name),
    status: pulse ? "ok" : undefined,
    pulse,
  };
}

export function chatAvatarHTML(
  name: string,
  opts: { size?: "xs" | "sm"; pulse?: boolean } = {},
): string {
  return avatarHTML({ ...chatAvatar(name, opts.pulse), size: opts.size ?? "sm" });
}

export interface ChatTaskRef {
  id: string;
  title?: string;
  board?: string;
  stage?: string;
  href?: string;
}

export function chatShortID(id: string): string {
  return id.slice(0, 6);
}

export function chatShortTitle(title: string): string {
  const key = title.match(/^([A-Z][A-Z0-9]+-\d+)/);
  if (key) return key[1];
  return title.length > 34 ? title.slice(0, 33) + "…" : title;
}

export function chatTaskChipHTML(
  task: ChatTaskRef,
  opts: { short?: boolean; removable?: boolean; removeLabel?: string } = {},
): string {
  const title = task.title ?? task.id;
  const label = opts.short ? chatShortTitle(title) : title;
  return tagHTML(`#${chatShortID(task.id)} ${label}`, {
    href: opts.removable ? undefined : task.href,
    title: [title, task.board, task.stage].filter(Boolean).join(" · "),
    attrs: { "data-task": task.id },
    removable: opts.removable && {
      label: opts.removeLabel ?? t("chat.ctx.remove_task"),
      attrs: { "data-cx-remove": "" },
    },
  });
}

export function chatInlineTaskHTML(task: ChatTaskRef): string {
  const title = task.title ?? task.id;
  return tagHTML(`#${chatShortID(task.id)} ${chatShortTitle(title)}`, {
    size: "sm",
    href: task.href ?? "#",
    title,
    attrs: { "data-task": task.id },
  });
}

export function chatUserHTML(o: {
  text: string;
  at?: string;
  id?: string;
  pending?: boolean;
  noteHTML?: string;
}): string {
  const when = o.pending ? t("chat.user.sending") : chatWhen(o.at ?? "");
  return messageHTML({
    role: "user",
    text: o.text,
    metaHTML: [esc(when), o.noteHTML].filter(Boolean).join(" · "),
    attrs: {
      "data-part": "user",
      "data-id": o.id,
      "data-pending": o.pending ? "" : undefined,
    },
  });
}

export function chatWhoHTML(agent: string, model = ""): string {
  const what = noteHTML({ tag: "span", size: "xs", text: model, attrs: { "data-part": "model" } });
  return `<div class="cx-who">${chatAvatarHTML(agent)}<strong>${esc(agent)}</strong>${what}</div>`;
}

export function chatAnswerHTML(html: string, attrs?: Attrs): string {
  return mdHTML(html, { compact: true, cls: "cx-answer", attrs });
}

export type ChatStepState = "ok" | "err" | "run";

const STEP_LOOK: Record<ChatStepState, { icon: string; tone: NoteTone }> = {
  ok: { icon: "check", tone: "ok" },
  err: { icon: "alert", tone: "danger" },
  run: { icon: "circle", tone: "quiet" },
};

function stepMark(state: ChatStepState): string {
  const { icon, tone } = STEP_LOOK[state];
  return noteHTML({ tag: "span", tone, html: icoSvg(icon, { size: "sm" }) });
}

export function chatStepHTML(call: ChatToolCall, state: ChatStepState = "ok", secs = 0): string {
  const i = chatToolInfo(call.name, call.hint);
  return listRowHTML({
    size: "xs",
    inline: true,
    leadHTML: stepMark(state),
    title: i.label,
    metaHTML: i.mono ? `<span class="mono">${esc(i.text)}</span>` : esc(i.text),
    aside: secs ? `${secs} s` : "",
    attrs: { "data-part": "step", "data-state": state },
  });
}

export function chatSubHTML(): string {
  return disclosureHTML({
    variant: "line",
    cls: "cx-sub",
    attrs: { "data-part": "sub" },
    bodyHTML: `<div class="cx-sub-steps"></div>${chatAnswerHTML("")}`,
  });
}

export function chatSubSumHTML(o: {
  state: ChatStepState;
  desc: string;
  tools: readonly ChatToolCall[];
  verdict?: string;
}): string {
  const rest = [o.desc, o.tools.length ? chatToolSummary(o.tools) : ""].filter(Boolean);
  const title = `<span class="disclosure-title"><strong>${esc(t("chat.tools.subagent"))}</strong> ${esc(rest.join(" · "))}</span>`;
  const verdict = o.verdict
    ? noteHTML({
        tag: "span",
        size: "xs",
        tone: "neutral",
        text: o.verdict,
        attrs: { "data-part": "verdict" },
      })
    : "";
  return `${stepMark(o.state)}<span class="cx-sub-head">${title}${verdict}</span>`;
}

export function chatSayStepEl(text: string): HTMLElement {
  const el = chatEl(
    noteHTML({ tag: "div", tone: "neutral", cls: "cx-say", attrs: { "data-part": "say" } }),
  );
  el.textContent = text.length > 240 ? text.slice(0, 239) + "…" : text;
  return el;
}

export function chatStepsSummary(o: {
  live?: boolean;
  ms?: number;
  steps: number;
  tools?: readonly ChatToolCall[];
}): string {
  const steps = t("chat.steps.count", { count: o.steps });
  const head = o.live
    ? t("chat.steps.working", { steps })
    : t("chat.steps.worked", { duration: chatDuration(o.ms ?? 0), steps });
  const kinds = o.tools?.length ? chatToolSummary(o.tools) : "";
  return esc(head) + (kinds ? ` <span class="muted">· ${esc(kinds)}</span>` : "");
}

export function chatStepsHTML(o: {
  leadHTML?: string;
  summaryHTML: string;
  bodyHTML: string;
  open?: boolean;
  turn?: string;
  id?: string;
}): string {
  const fold = disclosureHTML({
    variant: "row",
    open: o.open,
    attrs: { "data-turn": o.turn },
    summaryHTML: `<span class="cx-steps-line">${o.leadHTML ?? ""}<span class="disclosure-title" data-part="steps-sum">${o.summaryHTML}</span></span>`,
    bodyHTML: `<div class="cx-steps-body">${o.bodyHTML}</div>`,
  });
  return rowGroupBoxedHTML(fold, { cls: "cx-steps", attrs: { "data-id": o.id } });
}

export function chatStepsNoteHTML(text: string): string {
  return noteHTML({ size: "xs", text, cls: "cx-say" });
}

export interface ChatEffect {
  action: string;
  task_id?: string;
  other_task_id?: string;
  detail?: string;
  count?: number;
  error?: boolean;
}

const EFFECT_KEYS: Record<string, string> = {
  created: "chat.effects.created",
  updated: "chat.effects.updated",
  moved: "chat.effects.moved",
  commented: "chat.effects.commented",
  linked: "chat.effects.linked",
  attached: "chat.effects.attached",
  deleted: "chat.effects.deleted",
  relaunched: "chat.effects.relaunched",
};

export function parseChatEffects(raw: string | undefined): ChatEffect[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v)
      ? v.filter((e): e is ChatEffect => !!e && typeof (e as ChatEffect).action === "string")
      : [];
  } catch {
    return [];
  }
}

export function chatEffectsHTML(
  effects: readonly ChatEffect[],
  chip: (id: string) => string,
): string {
  if (!effects.length) return "";
  const rows = effects.map((e) => {
    const key = EFFECT_KEYS[e.action];
    if (!key) return "";
    let what = t(key);
    if (e.action === "moved" && e.count && e.count > 1)
      what = t("chat.effects.moved_many", { count: e.count });
    else if (e.action === "moved" && e.detail)
      what = t("chat.effects.moved_to", { stage: e.detail });
    const task = e.task_id ? chip(e.task_id) : "";
    const other = e.other_task_id
      ? `<span>${esc(t("chat.effects.with"))}</span>${chip(e.other_task_id)}`
      : "";
    if (e.error) {
      const why = e.detail
        ? t("chat.effects.failed_why", { detail: e.detail })
        : t("chat.effects.failed");
      return `<div class="cx-fx-row text-danger" data-error>${icoSvg("alert", { size: "sm" })}<span>${esc(what)}</span>${task}<span>${esc(why)}</span></div>`;
    }
    return `<div class="cx-fx-row"><span>${esc(what)}</span>${task}${other}</div>`;
  });
  return calloutHTML({
    tone: "accent",
    title: t("chat.effects.label"),
    bodyHTML: `<div class="cx-fx">${rows.join("")}</div>`,
  });
}

function footPart(text: string): string {
  return noteHTML({ tag: "span", size: "xs", text });
}

export function chatFootHTML(o: { parts: string[]; actions?: boolean }): string {
  const button = (act: string, icon: string, label: string) =>
    buttonHTML({
      iconOnly: true,
      variant: "ghost",
      size: "sm",
      icon,
      label,
      attrs: { "data-cx-act": act },
    });
  const acts = o.actions
    ? `<span class="cx-foot-acts">${button("copy", "copy", t("chat.foot.copy"))}${button("retry", "refresh", t("chat.foot.retry"))}</span>`
    : "";
  return `<div class="cx-foot">${o.parts.filter(Boolean).map(footPart).join("")}${acts}</div>`;
}

export function chatFootEl(parts: string[]): HTMLElement {
  return chatEl(chatFootHTML({ parts }));
}

export function chatCost(usd: number): string {
  if (!usd) return "";
  return t("chat.foot.cost", {
    cost: usd.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  });
}

export function chatTokens(n: number): string {
  if (n >= 1_000_000)
    return (n / 1_000_000).toLocaleString(locale, { maximumFractionDigits: 1 }) + " M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
}

export function chatWorkingHTML(o: { stop?: boolean } = {}): string {
  const stop = o.stop
    ? buttonHTML({
        size: "sm",
        icon: "stop",
        label: t("chat.live.stop"),
        attrs: { "data-cx-act": "stop" },
      })
    : "";
  return listRowHTML({
    size: "sm",
    boxed: true,
    inline: true,
    leadHTML: dotHTML("accent", { pulse: true }),
    title: t("chat.live.starting"),
    titleAttrs: { "data-part": "working-what" },
    metaHTML: `<span class="mono" data-part="working-now"></span>`,
    asideHTML: `<span data-part="working-clock">0:00</span>`,
    actionsHTML: stop,
    cls: "cx-working",
    attrs: { role: "status" },
  });
}

export function chatLoadingHTML(): string {
  return `<div class="cx-loading" role="status">${noteHTML({ text: t("chat.live.loading") })}${skeletonHTML({ lines: 3 })}</div>`;
}

export function chatStoppedHTML(): string {
  return listRowHTML({
    size: "sm",
    boxed: true,
    dim: true,
    leadHTML: icoSvg("stop", { size: "sm" }),
    title: t("chat.live.stopped"),
  });
}

export function chatFailHTML(o: {
  text: string;
  canceled?: boolean;
  transcript?: boolean;
}): string {
  const button = (act: string, label: string, icon?: string) =>
    buttonHTML({ size: "sm", icon, label, attrs: { "data-cx-act": act } });
  return calloutHTML({
    tone: "danger",
    icon: o.canceled ? "stop" : "alert",
    title: o.canceled ? t("chat.fail.canceled_head") : t("chat.fail.head"),
    body: o.text,
    actionsHTML:
      button("retry", t("chat.fail.retry"), "refresh") +
      (o.transcript ? button("transcript", t("chat.fail.transcript")) : ""),
    attrs: { role: "group", "data-part": "fail" },
  });
}

export interface ChatAsk {
  id: string;
  status: "pending" | "confirmed" | "failed" | "canceled";
  text: string;
  call?: string;
  state?: string;
  busy?: boolean;
}

export const ASKS_SETTLED = "settled";

const askLine = (icon: string, titleHTML: string) =>
  `${icon ? icoSvg(icon) : ""}<span class="disclosure-title">${titleHTML}</span>`;

function askRowHTML(a: ChatAsk, open: boolean): string {
  const waits = a.status === "pending";
  const failed = a.status === "failed";
  const state = a.state ?? "";
  const settled = waits || failed ? "" : state;
  const heard = settled ? `<span class="visually-hidden">${esc(state)}: </span>` : "";
  const mark = a.status === "confirmed" ? "check" : "x";
  const line = disclosureHTML({
    variant: "line",
    open,
    attrs: { "data-ask": a.id },
    summaryHTML: askLine(
      waits ? "" : mark,
      waits ? `<strong>${esc(a.text)}</strong>` : heard + esc(a.text),
    ),
    bodyHTML: [a.call, settled]
      .filter(Boolean)
      .map((text) => `<div>${esc(text)}</div>`)
      .join(""),
  });
  const why = failed && state ? `<div class="cx-ask-why text-danger">${esc(state)}</div>` : "";
  const buttons = waits
    ? `<div class="cx-ask-acts">${buttonHTML({
        variant: "danger",
        size: "sm",
        label: t("chat.actions.confirm"),
        disabled: a.busy,
        attrs: { "data-cx-act": "confirm" },
      })}${buttonHTML({
        size: "sm",
        label: t("common.buttons.cancel"),
        disabled: a.busy,
        attrs: { "data-cx-act": "cancel" },
      })}</div>`
    : "";
  return `<div class="cx-ask" data-action-id="${esc(a.id)}" data-status="${esc(a.status)}">${line}${why}${buttons}</div>`;
}

export function chatAsksHTML(o: {
  agent: string;
  asks: readonly ChatAsk[];
  open?: ReadonlySet<string>;
}): string {
  const of = (...s: Array<ChatAsk["status"]>) => o.asks.filter((a) => s.includes(a.status));
  const list = (asks: readonly ChatAsk[]) =>
    `<div class="cx-asks-list">${asks.map((a) => askRowHTML(a, o.open?.has(a.id) ?? false)).join("")}</div>`;
  const settled = of("confirmed", "canceled");
  const failed = of("failed");
  const waiting = of("pending");
  const parts: string[] = [];
  if (settled.length > 1) {
    const counts = [
      [of("confirmed").length, "chat.actions.confirmed_many"] as const,
      [of("canceled").length, "chat.actions.canceled_many"] as const,
    ].filter(([n]) => n > 0);
    const sum = counts.map(([count, key]) => t(key, { count })).join(" · ");
    const folded = disclosureHTML({
      variant: "line",
      cls: "cx-asks-settled",
      open: o.open?.has(ASKS_SETTLED),
      attrs: { "data-ask": ASKS_SETTLED },
      summaryHTML: askLine(of("confirmed").length ? "check" : "x", esc(sum)),
      bodyHTML: list(settled),
    });
    parts.push(calloutHTML({ bodyHTML: folded }));
  } else if (settled.length) parts.push(calloutHTML({ bodyHTML: list(settled) }));
  if (failed.length) parts.push(calloutHTML({ tone: "danger", bodyHTML: list(failed) }));
  if (waiting.length) {
    const title =
      waiting.length > 1
        ? t("chat.actions.asks_many", { agent: o.agent, count: waiting.length })
        : t("chat.actions.asks_confirmation", { agent: o.agent });
    parts.push(calloutHTML({ tone: "warn", icon: "alert", title, bodyHTML: list(waiting) }));
  }
  return parts.join("");
}

export type ChatRowState = "running" | "needs_you" | "error" | "idle";

const STATE_KEYS: Record<ChatRowState, string> = {
  running: "chat.rows.running",
  needs_you: "chat.rows.needs_you",
  error: "chat.rows.error",
  idle: "chat.rows.idle",
};

const STATE_TONES: Record<ChatRowState, BadgeTone> = {
  running: "ok",
  needs_you: "warn",
  error: "danger",
  idle: "muted",
};

export function chatStateBadge(
  state: ChatRowState,
  label?: string,
): { label: string; tone: BadgeTone } {
  return { label: label ?? t(STATE_KEYS[state]), tone: STATE_TONES[state] };
}

export function chatStateHTML(state: ChatRowState): string {
  const { label, tone } = chatStateBadge(state);
  return badgeHTML(label, tone, { shape: "pill", size: "sm" });
}

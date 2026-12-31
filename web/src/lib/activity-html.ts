import { t } from "../i18n";
import {
  noteLink,
  prOpenedText,
  prRef,
  relTime,
  runDurationText,
  stoppedText,
  turnsText,
  type RunInfo,
  type StreamComment,
  type StreamEvent,
  type SystemEntry,
  type Viewer,
} from "./activity";
import { causeLink, causePicksAgent, quotaLink, runBadgeTone, type Tone } from "./task-detail";
import { mergedText } from "./history";
import { fmtDate, fmtDayClock } from "./time";
import {
  avatarHTML as uiAvatarHTML,
  attrsHTML,
  badgeHTML,
  buttonHTML,
  calloutHTML,
  commentNoteHTML,
  composerHTML,
  disclosureHTML,
  esc,
  glyphHTML,
  listRowHTML,
  mdHTML,
  noteHTML,
  rowGroupBoxedHTML,
  tagHTML,
  type Attrs,
  type MenuEntry,
  type TagTone,
} from "./ui";
import {
  isBlocker,
  isBlocking,
  questionItems,
  recordedAnswer,
  type TaskQuestion,
} from "./questions";
import type { Thread } from "./threads";

export interface ActivityCtx {
  now: number;
  stageLabel(id: string): string;
  eventLabel(kind: string): string;
  liveAction?(runID: string): string;
  viewer?: Viewer | null;
  eventText?(e: { kind: string; payload?: Record<string, unknown> | null }): string;
  eventLine?(ev: StreamEvent): string;
  fixedAbove?: string;
}

interface ActButtonOptions {
  icon?: string;
  danger?: boolean;
  title?: string;
  href?: string;
}

function actButton(label: string, attrs: Attrs, opts: ActButtonOptions = {}): string {
  return buttonHTML({
    label,
    icon: opts.icon,
    href: opts.href,
    size: "sm",
    variant: opts.danger ? "danger" : "ghost",
    title: opts.title,
    attrs,
  });
}

export function timeHTML(iso: string, now: number): string {
  if (!iso) return "";
  return `<time class="comment-time" datetime="${esc(iso)}" data-ts="${esc(iso)}" title="${esc(fmtDate(iso))}">${esc(relTime(iso, now))}</time>`;
}

export type AuthorKind = "agent" | "person" | "system";

export function authorKind(source: string | undefined): AuthorKind {
  if (source === "agent" || source === "auditor") return "agent";
  if (source === "system" || source === "automation") return "system";
  return "person";
}

export function avatarHTML(kind: AuthorKind, name: string): string {
  return uiAvatarHTML({ kind, name });
}

const SOURCE_TONE: Record<string, TagTone> = {
  agent: "special",
  auditor: "warn",
  system: "muted",
};

export function sourceTagHTML(source: string, label: string): string {
  return tagHTML(label, { size: "sm", tone: SOURCE_TONE[source] ?? "neutral" });
}

export function runningForText(startedAt: string, now: number): string {
  const run = { startedAt, finishedAt: "" } as RunInfo;
  return t("lib.activity.run.for", { duration: runDurationText(run, now) });
}

const RUN_STATE: Record<RunInfo["state"], { word: string; tone: Tone; icon: string }> = {
  running: { word: "lib.activity.run.state.running", tone: "info", icon: "" },
  queued: { word: "lib.activity.run.state.queued", tone: "muted", icon: "i-clock" },
  done: { word: "lib.activity.run.state.done", tone: "success", icon: "i-check-circle" },
  failed: { word: "lib.activity.run.state.failed", tone: "danger", icon: "i-x-circle" },
  ended: { word: "lib.activity.run.state.ended", tone: "muted", icon: "i-circle" },
  not_started: { word: "lib.activity.run.state.not_started", tone: "danger", icon: "i-x-circle" },
  stopped: { word: "lib.activity.run.state.stopped", tone: "muted", icon: "i-power" },
  out_of_turns: { word: "lib.activity.run.state.out_of_turns", tone: "danger", icon: "i-alert" },
};

function runErrorHTML(text: string, fixHTML = ""): string {
  return calloutHTML({
    tone: "danger",
    icon: "i-alert",
    body: text,
    actionsHTML: fixHTML || undefined,
  });
}

function fixLink(link: { href: string; label: string } | null): string {
  return link ? actButton(link.label, {}, { href: link.href }) : "";
}

function causeFix(cause: string | undefined, ctx: ActivityCtx): string {
  if (!cause) return "";
  if (causePicksAgent(cause)) {
    if (causePicksAgent(ctx.fixedAbove)) return "";
    return actButton(t("lib.task_detail.cause.pick_agent"), { "data-pick-agent": true });
  }
  return cause === ctx.fixedAbove ? "" : fixLink(causeLink(cause));
}

function runStateWord(run: RunInfo): string {
  if (run.state === "not_started") {
    if (run.cause === "credential") return "lib.task_detail.run.credential_blocked";
    if (causePicksAgent(run.cause)) return "lib.task_detail.run.no_agent";
  }
  return RUN_STATE[run.state].word;
}

export function runPillHTML(run: RunInfo): string {
  const st = RUN_STATE[run.state];
  return badgeHTML(t(runStateWord(run)), runBadgeTone(st.tone), {
    shape: "pill",
    icon: st.icon || undefined,
    pulse: !st.icon,
    attrs: { "data-run-state": run.state },
  });
}

export function runNoticesHTML(run: RunInfo, ctx: ActivityCtx, errorLine = ""): string[] {
  const action = run.state === "running" ? (ctx.liveAction?.(run.id) ?? "") : "";
  const lines: string[] = [];
  if (run.state === "running")
    lines.push(
      noteHTML({
        text: action,
        mono: true,
        tone: "neutral",
        attrs: { "data-run-action": run.id, hidden: !action },
      }),
    );
  if (run.state === "queued")
    lines.push(
      noteHTML({
        html: `${esc(run.reason || t("lib.activity.run.queued_wait"))} ${run.wait === "room" ? fixLink(quotaLink()) : ""}`,
        tone: "neutral",
      }),
    );
  if (run.state === "not_started")
    lines.push(
      runErrorHTML(run.reason || t("lib.activity.run.not_started_why"), causeFix(run.cause, ctx)),
    );
  if (run.state === "out_of_turns") {
    const turns = turnsText(run);
    lines.push(runErrorHTML(turns || t("lib.activity.run.used_every_turn")));
  }
  if (run.state === "stopped")
    lines.push(noteHTML({ text: stoppedText(run, ctx.viewer), tone: "neutral" }));
  if (run.state === "failed") {
    const exit = run.exit !== null ? t("lib.activity.run.exit", { code: run.exit }) : "";
    lines.push(runErrorHTML([exit, errorLine].filter(Boolean).join(". ")));
  }
  return lines;
}

function addressLink(url: string, label: string): string {
  return buttonHTML({
    label,
    href: url,
    variant: "link",
    attrs: { target: "_blank", rel: "noreferrer" },
  });
}

function systemText(e: SystemEntry, ctx: ActivityCtx): string {
  if (e.kind === "note" && e.note) {
    return `${esc(excerpt(e.note.body ?? "", 240))} ${fixLink(noteLink(e.note.key))}`.trim();
  }
  const ev = e.event;
  if (!ev) return "";
  const p = ev.payload ?? {};
  if (e.kind === "stage" && typeof p.from === "string" && typeof p.to === "string") {
    return esc(
      t("lib.activity.sys.stage", { from: ctx.stageLabel(p.from), to: ctx.stageLabel(p.to) }),
    );
  }
  if (ev.kind === "pr_opened") {
    const url = typeof p.url === "string" ? p.url : (ev.summary ?? "");
    return `${esc(prOpenedText(p))} ${url ? addressLink(url, prRef(url)) : ""}`.trim();
  }
  const line = ctx.eventLine?.(ev) ?? "";
  if (line) return esc(line);
  const label = ctx.eventLabel(ev.kind);
  if (ev.kind === "preview_url" && typeof p.url === "string" && /^https?:\/\//.test(p.url)) {
    return `${esc(label)} ${addressLink(p.url, p.url)}`;
  }
  const merged = ev.kind === "branch_merged" ? mergedText(p) : "";
  if (merged) return esc([merged, ev.actor].filter(Boolean).join(" · "));
  const own = ctx.eventText?.(ev) ?? "";
  const said = own !== "" ? own : (ev.summary ?? "");
  const summary = said && said !== label ? said : "";
  return esc([label, summary].filter(Boolean).join(" · "));
}

export function systemTextHTML(e: SystemEntry, ctx: ActivityCtx): string {
  return systemText(e, ctx);
}

export function threadNoteHTML(c: StreamComment, ctx: ActivityCtx): string {
  const entry: SystemEntry = { id: c.id, at: c.created_at, kind: "note", note: c };
  return commentNoteHTML({
    id: `comment-${c.id}`,
    html: systemText(entry, ctx),
    timeHTML: timeHTML(c.created_at, ctx.now),
  });
}

export function earlierRepliesHTML(rootID: string, hidden: number): string {
  return `<div>${buttonHTML({
    label: t("lib.activity.thread.show_earlier", { count: hidden }),
    variant: "link",
    attrs: { "data-thread-expand": rootID },
  })}</div>`;
}

export function excerpt(body: string, max = 90): string {
  const flat = body
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*`>]/g, "")
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + "…" : flat;
}

export function resolvedLineHTML<C extends StreamComment>(
  th: Thread<C>,
  who: string,
  ctx: ActivityCtx,
): string {
  const root = th.root;
  const text = who
    ? t("lib.activity.thread.resolved_line", {
        excerpt: excerpt(root.body ?? ""),
        who,
        count: th.replies.length,
      })
    : t("lib.activity.thread.resolved_line_nobody", {
        excerpt: excerpt(root.body ?? ""),
        count: th.replies.length,
      });
  return listRowHTML({
    size: "sm",
    dim: true,
    attrs: { "data-thread": root.id, "data-folded": true },
    leadHTML: glyphHTML({ icon: "check", tone: "ok" }),
    title: text,
    asideHTML: root.resolved_at ? timeHTML(root.resolved_at, ctx.now) : "",
    actionsHTML: actButton(t("lib.activity.thread.show"), {
      "data-thread-show": root.id,
      "aria-label": t("lib.activity.thread.show_label", {
        excerpt: excerpt(root.body ?? "", 40),
      }),
    }),
  });
}

export interface ThreadActionsInput {
  id: string;
  replies: number;
  resolved: boolean;
  agent: string;
  goneAgent?: string;
  stageAgent?: string;
  canSubtask: boolean;
  canHide?: boolean;
  seeActivity?: boolean;
  offerSend?: boolean;
  offerReply?: boolean;
}

interface ThreadAction {
  attr: string;
  label: string;
  icon: string;
  title?: string;
  kbd?: string;
  disabled?: boolean;
  attrs?: Attrs;
}

function threadActions(a: ThreadActionsInput): ThreadAction[] {
  const out: ThreadAction[] = [];
  if (a.offerReply !== false)
    out.push({
      attr: "data-thread-reply",
      label: t("lib.activity.thread.reply"),
      icon: "message",
      kbd: "R",
    });
  if (a.replies > 0) {
    out.push({
      attr: "data-thread-resolve",
      label: a.resolved ? t("lib.activity.thread.reopen") : t("lib.activity.thread.resolve"),
      icon: a.resolved ? "refresh" : "check",
      kbd: "X",
      attrs: { "data-resolved": a.resolved ? "false" : "true" },
    });
    if (!a.resolved && a.offerSend !== false) {
      const missing =
        a.stageAgent && !a.goneAgent
          ? t("lib.activity.thread.send_to", { agent: a.stageAgent })
          : t("lib.activity.thread.send_to_stage");
      out.push({
        attr: "data-thread-apply",
        icon: "send",
        disabled: !a.agent,
        label: a.agent ? t("lib.activity.thread.send_to", { agent: a.agent }) : missing,
        title: a.agent
          ? t("lib.activity.thread.send_to_title", { agent: a.agent })
          : a.goneAgent
            ? t("lib.activity.thread.send_to_agent_gone", { agent: a.goneAgent })
            : t("lib.activity.thread.send_to_never_ran"),
      });
    }
  }
  if (a.canSubtask)
    out.push({
      attr: "data-thread-subtask",
      label: t("lib.activity.thread.make_subtask"),
      icon: "plus",
    });
  if (a.canHide)
    out.push({ attr: "data-thread-hide", label: t("lib.activity.thread.hide"), icon: "minimize" });
  if (a.seeActivity)
    out.push({
      attr: "data-see-activity",
      label: t("lib.activity.thread.see_activity"),
      icon: "clock",
    });
  return out;
}

export function threadActionsHTML(a: ThreadActionsInput): string {
  const links = threadActions(a).map((x) =>
    buttonHTML({
      label: x.label,
      variant: "link",
      title: x.title,
      attrs: { [x.attr]: a.id, ...x.attrs, ...(x.disabled ? { "aria-disabled": "true" } : {}) },
    }),
  );
  return `<div class="act-links">${links.join("")}</div>`;
}

export function threadMenuEntries(a: ThreadActionsInput): MenuEntry[] {
  return threadActions(a).map((x) => ({
    title: x.label,
    sub: x.disabled ? x.title : undefined,
    icon: x.icon,
    kbd: x.kbd,
    key: x.kbd?.toLowerCase(),
    disabled: x.disabled,
    attrs: { [x.attr]: a.id, ...x.attrs },
  }));
}

export function threadMenuButtonHTML(a: ThreadActionsInput, who: string): string {
  if (threadActions(a).length === 0) return "";
  return buttonHTML({
    label: t("lib.activity.thread.actions_for", { who }),
    icon: "more",
    iconOnly: true,
    size: "sm",
    variant: "ghost",
    attrs: { "data-thread-menu": a.id, "aria-haspopup": "menu", "aria-expanded": "false" },
  });
}

export function applyFormHTML(rootID: string, agent: string, note: string): string {
  return composerHTML({
    variant: "thread",
    label: t("lib.activity.thread.apply_note_label", { agent }),
    placeholder: t("lib.activity.thread.apply_note_placeholder"),
    value: note,
    cancel: true,
    cancelAttrs: { "data-thread-apply-cancel": rootID },
    submitLabel: t("lib.activity.thread.send_to", { agent }),
    ready: true,
    submitAttrs: { "data-thread-apply-send": rootID },
    inputCls: "thread-apply-note",
    cls: "thread-apply",
    attrs: { "data-thread-apply-form": rootID },
  });
}

export function listedQuestions(qs: TaskQuestion[] | undefined): TaskQuestion[] {
  const shown = (qs ?? []).filter((q) => questionItems(q).length > 0);
  const at = (q: TaskQuestion) => q.created_at ?? "";
  const open = shown
    .filter((q) => q.status === "open")
    .sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));
  const rest = shown
    .filter((q) => q.status !== "open")
    .sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0));
  return [...open, ...rest];
}

export function questionHeadline(q: TaskQuestion): { header: string; text: string; more: number } {
  const items = questionItems(q);
  const first = items.at(0);
  const text =
    (first?.question ?? "")
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  return { header: (first?.header ?? "").trim(), text, more: Math.max(0, items.length - 1) };
}

export function questionRowBodyId(id: string): string {
  return `q-row-${id}`;
}

export interface QuestionCardOptions {
  expanded: boolean;
  stageLabel: (id: string) => string;
  agentAvatarHTML: string;
  personAvatarHTML: string;
  answeredBy: string;
  answeredByViewer: boolean;
  formHTML?: string;
  repliesHTML?: string;
}

function questionStateText(q: TaskQuestion, o: QuestionCardOptions): string {
  if (q.status === "open") return t("lib.activity.question.waiting");
  if (q.status === "canceled") return t("lib.activity.question.canceled");
  const when = q.answered_at ? fmtDayClock(q.answered_at) : "";
  if (o.answeredByViewer) return t("lib.activity.question.you_answered", { when });
  return o.answeredBy
    ? t("lib.activity.question.who_answered", { who: o.answeredBy, when })
    : t("lib.activity.question.answered_at", { when });
}

function questionAnswerText(q: TaskQuestion, i: number): string {
  const a = recordedAnswer(q).answers.find((x) => x.question_index === i);
  if (!a) return "";
  return [(a.selected ?? []).join(", "), a.other ?? ""].filter(Boolean).join(" · ");
}

export function questionCardHTML(q: TaskQuestion, o: QuestionCardOptions): string {
  const items = questionItems(q);
  const open = q.status === "open";
  const bodyId = questionRowBodyId(q.id);
  const named = (q.agent ?? "").trim();
  const agent = named !== "" ? named : t("lib.activity.question.unnamed");
  const heads = items
    .map((it) => (it.header ?? "").trim())
    .filter(Boolean)
    .join(" · ");
  const stateHTML = noteHTML({
    tag: "span",
    text: questionStateText(q, o),
    tone: open ? "warn" : "quiet",
    attrs: { "data-q-state": q.status },
  });
  const row = listRowHTML({
    as: "button",
    size: "sm",
    expanded: o.expanded,
    leadHTML: o.agentAvatarHTML,
    title: agent,
    badgesHTML: tagHTML(t("lib.activity.question.count", { count: items.length }), {
      size: "sm",
      tone: "special",
      icon: isBlocker(q) ? "i-alert" : "i-help",
    }),
    metaHTML: [heads ? `<span data-q-heads>${esc(heads)}</span>` : "", open ? "" : stateHTML]
      .filter(Boolean)
      .join(" · "),
    asideHTML: open ? stateHTML : "",
    attrs: { "data-q-toggle": q.id, "aria-controls": bodyId },
  });
  const info = [
    isBlocking(q)
      ? t("lib.activity.question.stopped_waited")
      : t("lib.activity.question.kept_working"),
    q.stage ? t("lib.activity.question.in_stage", { stage: o.stageLabel(q.stage) }) : "",
    q.created_at ? t("lib.activity.question.asked", { when: fmtDayClock(q.created_at) }) : "",
  ]
    .filter(Boolean)
    .map(esc)
    .join(" · ");
  const see = q.comment_id
    ? ` · ${buttonHTML({ label: t("lib.activity.thread.see_activity"), variant: "link", attrs: { "data-see-activity": q.comment_id } })}`
    : "";
  const answerHTML = (text: string, attrs: Attrs = {}) =>
    `<div${attrsHTML({ class: "question-answer", "data-q-answer": true, ...attrs })}>${o.personAvatarHTML}<strong>${esc(text)}</strong></div>`;
  const asked = items
    .map((it, i) => {
      const given =
        q.status === "answered"
          ? answerHTML(questionAnswerText(q, i) || t("lib.activity.question.no_answer"))
          : "";
      const offered =
        q.status === "answered" && (it.options ?? []).length
          ? disclosureHTML({
              variant: "line",
              summary: t("lib.activity.question.options"),
              bodyHTML: mdHTML(
                `<ul>${(it.options ?? []).map((op) => `<li><strong>${esc(op.label)}</strong> ${esc(op.description ?? "")}</li>`).join("")}</ul>`,
                { compact: true },
              ),
            })
          : "";
      const head = it.header ? noteHTML({ text: it.header, size: "xs", strong: true }) : "";
      return `<div class="question-item">${head}<div>${esc(it.question)}</div>${given}${offered}</div>`;
    })
    .join("");
  const note = recordedAnswer(q).note;
  const said = q.status === "answered" && note ? answerHTML(note, { "data-q-answer": "note" }) : "";
  const what = open && o.formHTML ? o.formHTML : asked + said;
  const body =
    `<div${attrsHTML({ class: "row-detail", id: bodyId, hidden: !o.expanded })}><div class="question-body">` +
    `${noteHTML({ html: info + see, attrs: { "data-q-info": true } })}${what}${o.repliesHTML ?? ""}</div></div>`;
  return rowGroupBoxedHTML(row + body, { attrs: { "data-question-row": q.id } });
}

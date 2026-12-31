import { t } from "../../i18n";
import { isViewer, viewerFor, type Viewer } from "../activity";
import { ApiError, api } from "../api";
import { apiBase, authDisabled, sessionInfo } from "../auth";
import { chatMd } from "../chat-markdown";
import {
  actionStateText,
  chatTimeline,
  isMentionBrief,
  replyTools,
  type ChatAction,
} from "../chat-drawer";
import { CHAT_TOPIC, FRAME_RESET, chatTurnTopic, events, type Frame } from "../events";
import { latest } from "../page";
import {
  buttonHTML,
  calloutEl,
  emptyStateHTML,
  esc,
  listRowHTML,
  makeToast,
  messageHTML,
  noteHTML,
} from "../ui";
import {
  chatAnswerHTML,
  chatAsksHTML,
  chatCost,
  chatDuration,
  chatEffectsHTML,
  chatEl,
  chatFailHTML,
  chatFootHTML,
  chatStepHTML,
  chatStepsHTML,
  chatStepsNoteHTML,
  chatStepsSummary,
  chatTokens,
  chatUserHTML,
  chatWhen,
  chatWhoHTML,
  parseChatEffects,
} from "../chat-ui";
import { ChatComposer, type ComposerCommand, type QueuedChip, type SendMode } from "./composer";
import {
  agentReady,
  loadChatAgents,
  loadTaskPicks,
  onTasksLoaded,
  taskChip,
  upgradeTaskIDs,
  type ChatAgentInfo,
  type TaskPick,
} from "./data";
import { LiveTurn } from "./live-turn";
import { lastID, Outbox, refusalText, type Kept } from "./unsent";

export type ChatStatus = "idle" | "running" | "needs_you" | "error";

export interface ChatInfo {
  id: string;
  workspace_id?: string;
  agent_type: string;
  task_id?: string;
  task_title?: string;
  task_board_id?: string;
  reused?: boolean;
  thread_id?: string;
  archived?: boolean;
  title: string;
  created_by?: string;
  delegated_by?: string;
  delegated_until?: string;
  topic?: string;
  status: ChatStatus;
  queue?: QueuedChip[];
  updated_at: string;
  last_message_preview?: string;
  last_message_at?: string;
}

export interface ChatMsg {
  id: string;
  role: string;
  author?: string;
  text: string;
  created_at: string;
  duration_ms?: number;
  input_tokens?: number;
  metadata?: Record<string, string>;
}

interface Refusal {
  code?: string;
  message: string;
  status: number;
}

export interface ChatEvent {
  chat_id?: string;
  message?: ChatMsg;
  turn_id?: string;
  queue?: QueuedChip[];
  action?: ChatAction;
  chat?: Partial<ChatInfo>;
}

export interface ConversationHost {
  chat: ChatInfo | null;
  agent: string;
  workspace?: string;
  commands: ComposerCommand[];
  suggestions?: () => Promise<string[]>;
  handoffFrom?: { id: string; title: string; agent: string };
  pickAgent?: boolean;
  createChat?: (agent: string, refs: string[]) => Promise<ChatInfo | null>;
  onCreated?: (chat: ChatInfo) => void;
  onAgent?: (type: string, started: boolean) => void;
  onCommand?: (id: string) => void;
  onTask?: (task: TaskPick) => void;
  onError?: (err: Refusal) => boolean;
  draft?: string;
  onDraft?: (text: string) => void;
  unsentKey?: (chatID: string) => string;
  variant?: "plain";
  sendMode?: "steer";
  placeholder?: string;
}

const toast = makeToast(4000);
const API = apiBase();
const PAGE = 30;
const MAX_RELOAD = 900;
const OLDER_MARGIN = 400;

export async function readViewer(): Promise<Viewer | null> {
  const [s, dev] = await Promise.all([sessionInfo(), authDisabled()]);
  return viewerFor(s?.user, dev);
}

function md(text: string): string {
  return chatMd(text, { mediaBase: API });
}

function num(v: string | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export class ChatConversation {
  chat: ChatInfo | null;
  private readonly host: ConversationHost;
  private readonly feed: HTMLElement;
  private readonly banner: HTMLElement;
  private readonly composer: ChatComposer;
  private readonly outbox: Outbox | null = null;
  private agent: string;
  private msgs: ChatMsg[] = [];
  private readonly actions = new Map<string, ChatAction>();
  private hasMore = false;
  private insertAt: Node | null = null;
  private loads = 0;
  private olderLoad: Promise<void> | null = null;
  private live: { turnID: string; view: LiveTurn; off: () => void } | null = null;
  private pinned = true;
  private readonly decidedHere = new Set<string>();
  private readonly deciding = new Set<string>();
  private readonly askGroups = new Map<Element, string[]>();
  private viewer: Viewer | null = null;
  private readonly offs: Array<() => void> = [];
  private destroyed = false;
  private readonly life = new AbortController();
  private readonly nextLoad = latest(this.life.signal);
  private handoff: ConversationHost["handoffFrom"];
  private readonly notesFor = new Set<string>();
  private queueEvents = 0;

  constructor(parent: HTMLElement, host: ConversationHost) {
    this.host = host;
    this.chat = host.chat;
    this.agent = host.chat?.agent_type ?? host.agent;
    this.handoff = host.handoffFrom;
    this.feed = document.createElement("div");
    this.feed.className = "cx-feed";
    this.feed.setAttribute("role", "log");
    this.feed.setAttribute("aria-live", "polite");
    this.banner = chatEl(noteHTML({ size: "xs", cls: "cx-banner" }));
    this.banner.hidden = true;
    this.composer = new ChatComposer({
      agent: this.agent,
      workspace: host.workspace ?? host.chat?.workspace_id,
      pickAgent: host.pickAgent ?? true,
      started: false,
      commands: host.commands,
      placeholder: this.placeholder(),
      livePlaceholder: host.sendMode === "steer" ? undefined : t("chat.composer.placeholder_live"),
      value: host.draft,
      onSubmit: (text, refs, mode) => this.submit(text, refs, mode),
      onAgent: (type) => this.pickAgent(type),
      onCommand: (id) => host.onCommand?.(id),
      onTask: (task) => host.onTask?.(task),
      onUnqueue: (id) => void this.unqueue(id),
      onInput: (text) => {
        host.onDraft?.(text);
        this.outbox?.typed(text);
      },
      onSettled: () => this.outbox?.returned(),
      onDiscard: () => this.outbox?.discard(),
      sendMode: host.sendMode,
      plain: host.variant === "plain",
    });
    if (host.unsentKey)
      this.outbox = new Outbox({
        key: host.unsentKey(this.chatID()),
        box: this.composer,
        known: () => (this.chat && !this.loads ? null : this.kept(this.msgs)),
        read: () => this.readKept(),
        onArrived: () => void this.load(),
      });
    parent.append(this.feed, this.banner);
    this.composer.mount(parent);

    this.feed.addEventListener("scroll", () => {
      this.pinned = this.feed.scrollHeight - this.feed.scrollTop - this.feed.clientHeight < 24;
      if (!this.pinned && this.feed.scrollTop < OLDER_MARGIN) void this.loadOlder();
    });
    this.feed.addEventListener("click", (e) => this.feedClick(e));
    this.feed.addEventListener(
      "toggle",
      (e) => {
        const d = e.target as HTMLDetailsElement;
        if (d.open && d.dataset.turn && !d.dataset.loaded) void this.loadSteps(d);
      },
      true,
    );
    this.offs.push(
      events.subscribe(
        CHAT_TOPIC,
        (f: Frame) => this.event(f.type, f.data as ChatEvent | undefined),
        {
          replay: false,
        },
      ),
      events.onReconnect(() => void this.load()),
      onTasksLoaded(() => {
        upgradeTaskIDs(this.feed);
        this.scrollToEnd();
      }),
    );
    void readViewer().then((v) => (this.viewer = v));
    void loadTaskPicks();
  }

  destroy(): void {
    this.destroyed = true;
    this.life.abort();
    this.stopLive();
    for (const off of this.offs) off();
    this.composer.destroy();
    this.outbox?.destroy();
    this.feed.remove();
    this.banner.remove();
  }

  focus(): void {
    this.composer.focus();
  }

  get text(): string {
    return this.composer.value;
  }

  private chatID(): string {
    return this.chat ? this.chat.id : "";
  }

  insertToken(ch: "#" | "@" | "/"): void {
    this.composer.insertToken(ch);
  }

  addRef(task: TaskPick): void {
    this.composer.addRef(task);
  }

  sendText(text: string): Promise<boolean> {
    return this.send(text, [], this.composer.enterMode());
  }

  private kept(msgs: readonly ChatMsg[]): Kept[] {
    return msgs.map((m) => ({
      id: m.id,
      text: m.text,
      mine: m.role === "user" && this.byViewer(m.author),
    }));
  }

  private byViewer(author: string | undefined): boolean {
    return !author || !this.viewer || isViewer(author, this.viewer);
  }

  private async readKept(): Promise<Kept[]> {
    if (!this.chat) return [];
    const { id } = this.chat;
    const [page, chat, viewer] = await Promise.all([
      this.fetchPage(id, PAGE),
      api.get<ChatInfo>(`/chats/${id}`),
      readViewer(),
    ]);
    this.viewer = viewer;
    return [...this.kept(page.msgs), ...this.keptQueue(chat)];
  }

  private keptQueue(chat: ChatInfo): Kept[] {
    return (chat.queue ?? []).map((q) => ({
      id: q.id,
      text: q.text,
      mine: this.byViewer(q.author),
      queued: true,
    }));
  }

  private get plain(): boolean {
    return this.host.variant === "plain";
  }

  setBanner(html: string): void {
    this.banner.innerHTML = html;
    this.banner.hidden = !html;
  }

  setDisabled(disabled: boolean): void {
    this.composer.setDisabled(disabled);
  }

  update(chat: ChatInfo): void {
    this.chat = chat;
    this.composer.setQueue(chat.queue ?? []);
  }

  private placeholder(): string {
    if (this.host.placeholder) return this.host.placeholder;
    return this.chat || this.handoff
      ? t("chat.composer.placeholder_agent", { agent: this.agent })
      : t("chat.composer.placeholder_new");
  }

  async load(): Promise<void> {
    if (!this.chat) {
      this.outbox?.settle([]);
      return this.renderEmpty();
    }
    const id = this.chat.id;
    const turn = this.nextLoad();
    const size = Math.min(Math.max(PAGE, this.msgs.length), MAX_RELOAD);
    let page: { msgs: ChatMsg[]; hasMore: boolean };
    let actions: ChatAction[] | null;
    try {
      [page, actions] = await Promise.all([
        this.fetchPage(id, size, "", turn.signal),
        api.get<ChatAction[]>(`/chats/${id}/actions`, { signal: turn.signal }).catch(() => null),
      ]);
    } catch (e) {
      if (turn.stale() || this.loads) return;
      this.renderLoadError(e);
      this.outbox?.settle(null);
      return;
    }
    const viewer = await readViewer();
    if (turn.stale()) return;
    this.viewer = viewer;
    this.loads++;
    const { msgs } = page;
    const scrollTop = this.feed.scrollTop;
    this.msgs = msgs;
    this.hasMore = page.hasMore;
    if (actions) {
      this.actions.clear();
      for (const a of actions) this.actions.set(a.id, a);
    }
    this.stopLive();
    this.feed.innerHTML = "";
    this.askGroups.clear();
    this.notesFor.clear();
    if (!msgs.length && !this.actions.size) await this.renderEmpty();
    if (turn.stale()) return;
    this.renderItems(msgs, Infinity);
    this.renderPending();
    if (!actions) this.renderActionsError();
    this.renderOlderButton();
    this.composer.setQueue(this.chat.queue ?? []);
    this.composer.setAgent(this.agent);
    this.restarted();
    if (this.chat.status === "running") {
      const last = [...msgs].reverse().find((m) => m.role === "user");
      if (last) this.startLive(last.id, Date.parse(last.created_at) || Date.now());
    }
    upgradeTaskIDs(this.feed);
    this.outbox?.settle([...this.kept(msgs), ...this.keptQueue(this.chat)]);
    if (this.pinned) this.scrollToEnd();
    else this.feed.scrollTop = scrollTop;
  }

  private renderLoadError(e: unknown): void {
    this.feed.innerHTML = emptyStateHTML({
      size: "sm",
      tone: "danger",
      title: t("chat.errors.load"),
      body: e instanceof ApiError ? e.message : t("common.status.daemon_offline"),
      action: { label: t("chat.fail.retry"), size: "sm", attrs: { "data-cx-act": "reload" } },
    });
  }

  private renderActionsError(): void {
    const actionsHTML = buttonHTML({
      size: "sm",
      label: t("chat.fail.retry"),
      attrs: { "data-cx-act": "reload" },
    });
    this.feed.append(
      calloutEl({ tone: "warn", icon: "alert", body: t("chat.errors.approvals"), actionsHTML }),
    );
  }

  private async fetchPage(
    chatID: string,
    size: number,
    before = "",
    signal?: AbortSignal,
  ): Promise<{ msgs: ChatMsg[]; hasMore: boolean }> {
    const q = before ? `&before=${encodeURIComponent(before)}` : "";
    const msgs = await api.get<ChatMsg[]>(`/chats/${chatID}/messages?limit=${size + 1}${q}`, {
      signal,
    });
    const hasMore = msgs.length > size;
    return { msgs: hasMore ? msgs.slice(1) : msgs, hasMore };
  }

  private renderItems(msgs: readonly ChatMsg[], until: number): void {
    const at = (iso: string) => Date.parse(iso) || 0;
    const from = this.hasMore && msgs.length ? at(msgs[0].created_at) : -Infinity;
    const actions = [...this.actions.values()].filter((a) => {
      const when = at(a.created_at);
      const drawn = this.askGroup(a.id) !== undefined;
      return !drawn && a.status !== "pending" && when < until && when >= from;
    });
    for (const item of chatTimeline(msgs, actions)) {
      if ("msg" in item) this.appendMsg(item.msg);
      else this.renderAction(item.action);
    }
  }

  private renderPending(): void {
    for (const a of this.actions.values()) if (a.status === "pending") this.renderAction(a);
  }

  private renderOlderButton(): void {
    this.feed.querySelector(":scope > .cx-older")?.remove();
    if (!this.hasMore) return;
    const el = document.createElement("div");
    el.className = "cx-older";
    el.innerHTML = buttonHTML({
      size: "sm",
      label: t("chat.older.load"),
      attrs: { "data-cx-act": "older" },
    });
    this.feed.prepend(el);
  }

  private loadOlder(): Promise<void> {
    if (!this.hasMore) return Promise.resolve();
    this.olderLoad ??= this.fetchOlder().finally(() => (this.olderLoad = null));
    return this.olderLoad;
  }

  private async fetchOlder(): Promise<void> {
    const chatID = this.chatID();
    const run = this.loads;
    const first = this.msgs.at(0);
    if (!chatID || !first) return;
    const btn = this.feed.querySelector<HTMLButtonElement>(":scope > .cx-older > button");
    if (btn) {
      btn.disabled = true;
      btn.textContent = t("chat.older.loading");
    }
    const stale = () => this.destroyed || this.chatID() !== chatID || run !== this.loads;
    let page: { msgs: ChatMsg[]; hasMore: boolean };
    try {
      page = await this.fetchPage(chatID, PAGE, first.id);
    } catch {
      if (!stale()) this.renderOlderButton();
      return;
    }
    if (stale()) return;
    const anchor = this.feed.querySelector<HTMLElement>(`[data-id="${CSS.escape(first.id)}"]`);
    const top = anchor?.getBoundingClientRect().top ?? 0;
    this.feed.dataset.paging = "";
    this.feed.setAttribute("aria-live", "off");
    this.msgs = [...page.msgs, ...this.msgs];
    this.hasMore = page.hasMore;
    this.feed.querySelector(":scope > .cx-older")?.remove();
    const until = Date.parse(first.created_at) || 0;
    this.insertAt = this.feed.firstChild;
    this.renderItems(page.msgs, until);
    this.insertAt = null;
    this.renderOlderButton();
    upgradeTaskIDs(this.feed);
    if (anchor) this.feed.scrollTop += anchor.getBoundingClientRect().top - top;
    requestAnimationFrame(() => {
      delete this.feed.dataset.paging;
      this.feed.setAttribute("aria-live", "polite");
    });
  }

  revealed(): void {
    this.scrollToEnd();
  }

  private restarted(): void {
    this.composer.setStarted(this.msgs.length > 0);
    this.composer.setPlaceholder(this.placeholder());
  }

  private async renderEmpty(): Promise<void> {
    const agents = await loadChatAgents(this.host.workspace ?? this.chat?.workspace_id);
    const late = () =>
      this.destroyed || this.msgs.length > 0 || !!this.feed.querySelector("[data-part=user]");
    if (late()) return;
    const a = agents.find((x) => x.type === this.agent);
    const hand = this.handoff
      ? t("chat.start.handoff", { title: this.handoff.title, agent: this.agent })
      : "";
    const sugg = this.chat || this.handoff ? [] : ((await this.host.suggestions?.()) ?? []);
    const gap = a && !agentReady(a) ? this.gapText(a) : "";
    if (late()) return;
    const body = [a?.description ?? "", hand, gap].filter(Boolean).map(esc).join("<br>");
    const start = emptyStateHTML({
      icon: "message",
      title: t("chat.start.title"),
      titleTag: "h3",
      bodyHTML: body || undefined,
    });
    const rows = sugg.map((s) =>
      listRowHTML({
        as: "button",
        size: "sm",
        boxed: true,
        wrap: "all",
        titleHTML: s,
        attrs: { "data-cx-sugg": "" },
      }),
    );
    this.feed.innerHTML = `<div class="cx-empty">${start}<div>${rows.join("")}</div></div>`;
  }

  private gapText(a: ChatAgentInfo): string {
    return !a.prompt_ready
      ? t("chat.new.hint_no_prompt", { agent: a.name })
      : t("chat.new.hint_no_llm", { agent: a.name });
  }

  private scrollToEnd(force = false): void {
    if (!force && !this.pinned) return;
    this.feed.scrollTop = this.feed.scrollHeight;
    this.pinned = true;
  }

  private addAnchor(): Node | null {
    const anchor = this.insertAt ?? this.live?.view.el;
    return anchor?.parentNode === this.feed ? anchor : null;
  }

  private add(html: string): HTMLElement {
    this.feed.querySelector(".cx-empty")?.remove();
    const el = chatEl(html);
    this.feed.insertBefore(el, this.addAnchor());
    el.querySelectorAll("img, video").forEach((m) =>
      m.addEventListener(m.tagName === "IMG" ? "load" : "loadedmetadata", () => this.scrollToEnd()),
    );
    return el;
  }

  private appendMsg(m: ChatMsg): void {
    if (m.id && this.feed.querySelector(`[data-id="${CSS.escape(m.id)}"]`)) return;
    if (m.role === "user") return this.appendUser(m);
    if (m.role === "assistant") return this.appendTurn(m);
    this.add(messageHTML({ role: "system", text: m.text, attrs: { "data-id": m.id } }));
  }

  private appendUser(m: ChatMsg): void {
    const meta: Partial<Record<string, string>> = m.metadata ?? {};
    if (this.plain && meta.brief === "evidence_new_case") {
      this.add(chatUserHTML({ text: meta.what ?? m.text, at: m.created_at, id: m.id }));
      return;
    }
    if (isMentionBrief(m) || meta.brief) {
      const lead =
        meta.brief === "evidence_recording"
          ? t("chat.brief.evidence_recording", { key: meta.case ?? "", env: meta.env ?? "" })
          : meta.brief === "evidence_new_case"
            ? t("chat.brief.evidence_new_case", { env: meta.env ?? "" })
            : t("chat.brief.summary");
      this.add(
        chatStepsHTML({
          summaryHTML: esc(lead),
          bodyHTML: chatAnswerHTML(md(m.text)),
          id: m.id,
        }),
      );
      return;
    }
    const note = meta.handoff_from ? esc(t("chat.user.handoff_note")) : "";
    this.add(chatUserHTML({ text: m.text, at: m.created_at, id: m.id, noteHTML: note }));
  }

  private appendTurn(m: ChatMsg): void {
    const meta: Partial<Record<string, string>> = m.metadata ?? {};
    const agent = this.chat?.agent_type ?? this.agent;
    const turnID = meta.turn_id ?? "";
    if (meta.error === "true") {
      if (this.plain && meta.canceled === "true") return this.restoreNotes(turnID, true);
      const who = this.plain ? "" : chatWhoHTML(agent);
      const html = `<div class="cx-turn" data-id="${esc(m.id)}" data-turn-of="${esc(turnID)}">${who}${chatFailHTML({ text: m.text, canceled: meta.canceled === "true", transcript: !this.plain && !!turnID })}</div>`;
      this.add(html);
      return;
    }
    if (this.plain) {
      this.restoreNotes(turnID);
      this.add(
        `<div class="cx-turn" data-id="${esc(m.id)}" data-turn-of="${esc(turnID)}">${chatAnswerHTML(md(m.text))}</div>`,
      );
      return;
    }
    const { calls, omitted } = replyTools(m);
    const steps = calls.length + omitted;
    const model = meta.model ?? "";
    const stepsHTML = steps
      ? chatStepsHTML({
          summaryHTML: chatStepsSummary({ ms: m.duration_ms ?? 0, steps, tools: calls }),
          bodyHTML:
            calls.map((c) => chatStepHTML(c)).join("") +
            (omitted ? chatStepsNoteHTML(t("chat.steps.omitted", { count: omitted })) : ""),
          turn: turnID,
        })
      : "";
    const ctx = num(meta.context_tokens);
    const foot = chatFootHTML({
      parts: [
        chatWhen(m.created_at),
        m.duration_ms ? chatDuration(m.duration_ms) : "",
        model,
        chatCost(num(meta.cost_usd)),
        ctx ? t("chat.foot.context", { tokens: chatTokens(ctx) }) : "",
      ],
      actions: true,
    });
    const fx = chatEffectsHTML(parseChatEffects(meta.effects), taskChip);
    this.add(
      `<div class="cx-turn" data-id="${esc(m.id)}" data-turn-of="${esc(turnID)}">${chatWhoHTML(agent)}${stepsHTML}${chatAnswerHTML(md(m.text))}${fx}${foot}</div>`,
    );
  }

  private restoreNotes(turnID: string, stopped = false): void {
    if (!turnID || !this.chat || this.notesFor.has(turnID)) return;
    this.notesFor.add(turnID);
    const place = this.add(`<div class="cx-turn" data-notes-of="${esc(turnID)}" hidden></div>`);
    const chatID = this.chat.id;
    void api
      .get<{ lines: string[] }>(`/chats/${chatID}/turns/${encodeURIComponent(turnID)}/transcript`)
      .then((r) => {
        if (this.destroyed || this.chatID() !== chatID || !place.isConnected) return;
        const notes = LiveTurn.notesHTML(r.lines, md, stopped);
        if (!notes.length) return place.remove();
        place.innerHTML = notes.map((h) => chatAnswerHTML(h, { "data-note": "" })).join("");
        place.hidden = false;
        this.scrollToEnd();
      })
      .catch(() => place.remove());
  }

  private async loadSteps(d: HTMLDetailsElement): Promise<void> {
    d.dataset.loaded = "1";
    const chatID = this.chat?.id;
    const turn = d.dataset.turn;
    if (!chatID || !turn) return;
    try {
      const r = await api.get<{ lines: string[] }>(
        `/chats/${chatID}/turns/${encodeURIComponent(turn)}/transcript`,
      );
      const replay = LiveTurn.stepsBody(r.lines, md);
      const body = d.querySelector(".cx-steps-body");
      if (!replay.stepCount() || !body) return;
      body.innerHTML = replay.stepsHTML();
    } catch {
      return;
    }
  }

  private askGroup(id: string): Element | undefined {
    for (const [el, ids] of this.askGroups) if (ids.includes(id)) return el;
    return undefined;
  }

  private renderAction(a: ChatAction): void {
    this.actions.set(a.id, a);
    if (a.status !== "pending") this.deciding.delete(a.id);
    const drawn = this.askGroup(a.id);
    if (drawn) return this.drawAsks(drawn);
    const anchor = this.addAnchor();
    const before = anchor ? anchor.previousSibling : this.feed.lastChild;
    const near = before instanceof Element ? this.askGroups.get(before) : undefined;
    if (near && before instanceof Element) {
      near.push(a.id);
      this.drawAsks(before);
    } else {
      const el = this.add('<div class="cx-asks" role="group"></div>');
      this.askGroups.set(el, [a.id]);
      this.drawAsks(el);
    }
    this.scrollToEnd();
  }

  private drawAsks(el: Element | undefined): void {
    const asks = (el && this.askGroups.get(el))?.flatMap((id) => this.actions.get(id) ?? []);
    if (!el || !asks?.length) return;
    const open = new Set(
      [...el.querySelectorAll<HTMLElement>("details[open]")].map((d) => d.dataset.ask ?? ""),
    );
    const focused = el.contains(document.activeElement);
    const statuses = new Set(asks.map((a) => a.status));
    const worst = (["pending", "failed"] as const).find((x) => statuses.has(x)) ?? "settled";
    el.setAttribute("data-status", worst);
    el.setAttribute("aria-label", t("chat.actions.group"));
    el.innerHTML = chatAsksHTML({
      agent: asks[0].agent,
      open,
      asks: asks.map((a) => ({
        id: a.id,
        status: a.status,
        text: a.summary,
        call: a.method && a.path ? `${a.method} ${a.path}` : "",
        state:
          a.status === "pending" ? "" : actionStateText(a, this.decidedHere.has(a.id), this.viewer),
        busy: this.deciding.has(a.id),
      })),
    });
    if (focused)
      (
        el.querySelector<HTMLElement>('.cx-ask[data-status="pending"] summary') ??
        el.querySelector<HTMLElement>("summary")
      )?.focus({ preventScroll: true });
  }

  private startLive(turnID: string, startedAt = Date.now()): void {
    if (!this.chat || this.destroyed) return;
    if (this.live?.turnID === turnID) return;
    this.stopLive();
    const chatID = this.chat.id;
    const view = new LiveTurn({
      agent: this.chat.agent_type,
      live: true,
      answer: true,
      notes: this.plain,
      startedAt,
      md,
      onStop: () => void this.cancel(),
      onChange: () => this.scrollToEnd(),
    });
    view.el.dataset.liveTurn = turnID;
    if (this.plain) {
      view.el.querySelector(":scope > .cx-who")?.remove();
      view.el.querySelector(":scope > .cx-steps")?.remove();
    }
    this.feed.querySelector(".cx-empty")?.remove();
    this.feed.appendChild(view.el);
    const off = events.subscribe(chatTurnTopic(chatID, turnID), (f: Frame) => {
      if (f.type === FRAME_RESET) return;
      if (f.type === "line") view.queue(String(f.data ?? ""));
    });
    this.live = { turnID, view, off };
    this.composer.setLive(true);
    this.scrollToEnd();
  }

  private keepNotes(stopped: boolean): void {
    if (!this.plain || !this.live) return;
    this.live.view.settle();
    if (stopped) this.live.view.keepLastAsNote();
    this.notesFor.add(this.live.turnID);
    const notes = this.live.view.el.querySelectorAll(":scope > [data-note]");
    if (!notes.length) return;
    const wrap = document.createElement("div");
    wrap.className = "cx-turn";
    wrap.dataset.notesOf = this.live.turnID;
    wrap.append(...notes);
    this.live.view.el.before(wrap);
  }

  private stopLive(): void {
    if (!this.live) return;
    this.live.off();
    this.live.view.destroy();
    this.live.view.el.remove();
    this.live = null;
    this.composer.setLive(false);
  }

  private async cancel(): Promise<void> {
    if (!this.chat) return;
    try {
      await api.post(`/chats/${this.chat.id}/turn/cancel`, {});
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t("chat.errors.offline_send"), "err");
    }
  }

  private event(type: string, ev: ChatEvent | undefined): void {
    if (!ev || !this.chat || ev.chat_id !== this.chat.id) return;
    switch (type) {
      case "message_added": {
        const m = ev.message;
        if (!m) return;
        if (m.role === "user") this.feed.querySelector("[data-part=user][data-pending]")?.remove();
        if (m.role === "assistant" && this.live) {
          this.keepNotes(m.metadata?.canceled === "true");
          this.stopLive();
        }
        if (!this.msgs.some((x) => x.id === m.id)) this.msgs.push(m);
        this.appendMsg(m);
        this.restarted();
        upgradeTaskIDs(this.feed);
        this.scrollToEnd(m.role === "user");
        return;
      }
      case "turn_started":
        this.chat.status = "running";
        if (ev.turn_id) this.startLive(ev.turn_id);
        return;
      case "turn_finished":
      case "turn_failed":
        this.chat.status = "idle";
        if (!this.live) this.composer.setLive(false);
        return;
      case "queue_changed":
        this.queueEvents++;
        this.chat.queue = ev.queue ?? [];
        this.composer.setQueue(this.chat.queue ?? []);
        return;
      case "action_pending":
      case "action_decided":
        if (ev.action) this.renderAction(ev.action);
        return;
      case "chat_updated":
        if (ev.chat) Object.assign(this.chat, ev.chat);
        return;
    }
  }

  private feedClick(e: Event): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button, a");
    if (!el) return;
    if (el.hasAttribute("data-cx-sugg")) {
      const plain = el.cloneNode(true) as HTMLElement;
      for (const chip of plain.querySelectorAll<HTMLElement>("[data-ref]"))
        chip.replaceWith(chip.dataset.ref ?? "");
      this.composer.value = plain.textContent;
      this.composer.focus();
      return;
    }
    const act = el.dataset.cxAct;
    if (!act) return;
    const turnEl = el.closest<HTMLElement>(".cx-turn");
    if (act === "copy") {
      const m = this.msgs.find((x) => x.id === turnEl?.dataset.id);
      if (m)
        void navigator.clipboard
          .writeText(m.text)
          .then(() => toast(t("chat.foot.copied"), "ok", 1500));
      return;
    }
    if (act === "older") return void this.loadOlder();
    if (act === "reload") return void this.load();
    if (act === "retry") return void this.retry(turnEl);
    if (act === "transcript") return void this.showTranscript(turnEl, el);
    if (act === "confirm" || act === "cancel") {
      if ((e as MouseEvent).detail > 1) return;
      const id = el.closest<HTMLElement>("[data-action-id]")?.dataset.actionId;
      if (id) void this.decide(id, act);
    }
  }

  private userTextOf(turnEl: HTMLElement | null): string {
    const turnID = turnEl?.dataset.turnOf;
    let m = turnID ? this.msgs.find((x) => x.id === turnID) : undefined;
    if (!m) {
      const i = this.msgs.findIndex((x) => x.id === turnEl?.dataset.id);
      m = [...this.msgs.slice(0, i < 0 ? this.msgs.length : i)]
        .reverse()
        .find((x) => x.role === "user");
    }
    return m?.text ?? "";
  }

  private async retry(turnEl: HTMLElement | null): Promise<void> {
    const turnID = turnEl?.dataset.turnOf;
    if (turnID && !this.msgs.some((x) => x.id === turnID)) await this.loadOlder();
    const text = this.userTextOf(turnEl);
    if (!text) return;
    await this.send(text, [], this.composer.enterMode());
  }

  private async showTranscript(turnEl: HTMLElement | null, btn: HTMLElement): Promise<void> {
    const turn = turnEl?.dataset.turnOf;
    if (!this.chat || !turn) return;
    (btn as HTMLButtonElement).disabled = true;
    try {
      const r = await api.get<{ lines: string[] }>(
        `/chats/${this.chat.id}/turns/${encodeURIComponent(turn)}/transcript`,
      );
      const replay = LiveTurn.stepsBody(r.lines, md);
      const html = chatStepsHTML({
        summaryHTML: chatStepsSummary({ ms: 0, steps: replay.stepCount(), tools: [] }),
        bodyHTML: replay.stepsHTML() || chatStepsNoteHTML(t("chat.fail.no_steps")),
        open: true,
      });
      turnEl.insertAdjacentHTML("beforeend", html);
      btn.remove();
    } catch {
      toast(t("chat.fail.no_transcript"), "info");
      (btn as HTMLButtonElement).disabled = false;
    }
  }

  private async decide(id: string, verb: "confirm" | "cancel"): Promise<void> {
    if (!this.chat || this.deciding.has(id)) return;
    this.deciding.add(id);
    this.drawAsks(this.askGroup(id));
    this.decidedHere.add(id);
    try {
      const a = await api.post<ChatAction>(`/chats/${this.chat.id}/actions/${id}/${verb}`, {});
      this.renderAction(a);
    } catch (e) {
      this.decidedHere.delete(id);
      this.deciding.delete(id);
      this.drawAsks(this.askGroup(id));
      toast(e instanceof ApiError ? e.message : t("chat.errors.offline_decide"), "err");
    }
  }

  private pickAgent(type: string): void {
    const started = this.msgs.length > 0 || !!this.chat;
    if (started) {
      this.host.onAgent?.(type, true);
      return;
    }
    this.agent = type;
    this.composer.setAgent(type);
    this.host.onAgent?.(type, false);
    if (!this.msgs.length) void this.renderEmpty();
  }

  private async unqueue(id: string): Promise<void> {
    if (!this.chat) return;
    try {
      const r = await api.del<{ queue: QueuedChip[] }>(
        `/chats/${this.chat.id}/queue/${encodeURIComponent(id)}`,
      );
      this.chat.queue = r.queue;
      this.composer.setQueue(this.chat.queue);
    } catch {
      return;
    }
  }

  private async submit(text: string, refs: string[], mode: SendMode): Promise<boolean> {
    if (!this.outbox) return this.send(text, refs, mode);
    return this.outbox.submit(text, async (left, key) => {
      const err = await this.post(left, refs, mode, key);
      if (!err) return null;
      if (this.destroyed && this.chat) this.sayRefusal(err);
      return this.host.onError?.(err) ? "" : err.message;
    });
  }

  private async send(text: string, refs: string[], mode: SendMode): Promise<boolean> {
    const err = await this.post(text, refs, mode);
    if (!err) return true;
    if (this.chat && !this.host.onError?.(err)) this.sayRefusal(err);
    return false;
  }

  private sayRefusal(err: Refusal): void {
    toast(err.status ? err.message : t("chat.errors.offline_send"), "err");
  }

  private async open(refs: string[]): Promise<ChatInfo | null> {
    const created = await this.host.createChat?.(this.agent, refs);
    if (!created) return null;
    this.chat = created;
    if (!created.reused) this.loads++;
    const kept = created.reused ? await this.readKept().catch(() => null) : [];
    if (this.host.unsentKey) this.outbox?.moveTo(this.host.unsentKey(created.id), lastID(kept));
    this.host.onCreated?.(created);
    return created;
  }

  private async post(
    text: string,
    refs: string[],
    mode: SendMode,
    key?: string,
  ): Promise<Refusal | null> {
    const chat = this.chat ?? (await this.open(refs));
    if (!chat) return { message: "", status: 0 };
    const steerOnly = mode === "steer" && this.host.sendMode === "steer";
    const pending =
      mode === "" || !this.live || steerOnly
        ? this.add(chatUserHTML({ text, pending: true }))
        : null;
    const eventsBefore = this.queueEvents;
    this.scrollToEnd(true);
    const body: Record<string, unknown> = { text };
    if (mode) body.mode = mode;
    if (refs.length) body.refs = refs;
    if (this.handoff && !this.msgs.length) body.handoff_from = this.handoff.id;
    try {
      const r = await api.post<{ message?: ChatMsg; queued?: QueuedChip }>(
        `/chats/${chat.id}/messages`,
        body,
        { sendKey: key },
      );
      const queued = r.queued;
      if (queued) {
        if (steerOnly) return null;
        pending?.remove();
        if (this.queueEvents !== eventsBefore) return null;
        chat.queue = [...(chat.queue ?? []).filter((q) => q.id !== queued.id), queued];
        this.composer.setQueue(chat.queue);
        return null;
      }
      const msg = r.message;
      if (msg) {
        pending?.remove();
        if (!this.msgs.some((x) => x.id === msg.id)) {
          this.msgs.push(msg);
          this.appendMsg(msg);
        }
        this.handoff = undefined;
        this.restarted();
        if (!this.live) this.startLive(msg.id, Date.parse(msg.created_at) || Date.now());
      }
      return null;
    } catch (e) {
      pending?.remove();
      if (!(e instanceof ApiError)) return { message: refusalText(e), status: 0 };
      if (e.status === 409 && mode === "")
        return this.post(text, refs, this.host.sendMode === "steer" ? "steer" : "queue", key);
      return {
        code: (e.body as { code?: string } | undefined)?.code,
        message: e.message,
        status: e.status,
      };
    }
  }
}

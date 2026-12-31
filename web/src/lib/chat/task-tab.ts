import { t } from "../../i18n";
import { ApiError, api } from "../api";
import { isViewer, type Viewer } from "../activity";
import { apiBase } from "../auth";
import { chatMd } from "../chat-markdown";
import { draftsReady, readDraft, saveDraft } from "../drafts";
import {
  CHAT_TOPIC,
  FRAME_END,
  FRAME_ERROR,
  FRAME_RESET,
  FRAME_WAITING,
  events,
  logsTopic,
} from "../events";
import {
  bindTabs,
  buttonHTML,
  confirmDialog,
  emptyStateHTML,
  esc,
  makeToast,
  messageHTML,
  paneBarClasses,
  tabsHTML,
  type TabItem,
} from "../ui";
import { chatAvatar, chatAvatarHTML, chatEl, chatStepsHTML, chatUserHTML } from "../chat-ui";
import { fmtDateClock } from "../time";
import { ChatComposer, type SendMode } from "./composer";
import { ChatConversation, readViewer, type ChatInfo } from "./conversation";
import { agentReady, lastAgent, loadChatAgents, rememberAgent } from "./data";
import { LiveTurn } from "./live-turn";
import { Outbox, refusalText, unsentOf, type Kept } from "./unsent";

export interface TaskChatHost {
  task: { id: string; title: string; board_id?: string; workspace_id?: string };
  stageLabel: (stage: string) => string;
  refresh: () => Promise<void> | void;
}

interface ConvMessage {
  id: string;
  role: string;
  author?: string;
  body: string;
  agent?: string;
  chat_id?: string;
  delivery?: string;
  created_at: string;
}

interface ConvItem {
  kind: "message" | "run";
  at: string;
  message?: ConvMessage;
  run_id?: string;
  agent?: string;
  stage?: string;
  turns?: number;
  live?: boolean;
}

interface AgentRow {
  id: string;
  task_id?: string;
  status?: string;
}

type View = { kind: "current" } | { kind: "past" } | { kind: "chat"; id: string } | { kind: "new" };

const toast = makeToast(4000);
const PANEL = "task-chat-panel";
const API = apiBase();
const md = (text: string) => chatMd(text, { mediaBase: API });

export class TaskChatTab {
  private readonly pane: HTMLElement;
  private readonly host: TaskChatHost;
  private readonly bar: HTMLElement;
  private readonly body: HTMLElement;
  private items: ConvItem[] = [];
  private chats: ChatInfo[] = [];
  private view: View = { kind: "current" };
  private conv: ChatConversation | null = null;
  private composer: ChatComposer | null = null;
  private outbox: Outbox | null = null;
  private viewer: Viewer | null = null;
  private opened = false;
  private feed: HTMLElement | null = null;
  private offs: Array<() => void> = [];
  private readonly offChat: () => void;
  private destroyed = false;

  constructor(pane: HTMLElement, host: TaskChatHost) {
    this.pane = pane;
    this.host = host;
    pane.innerHTML = `<div class="cx-pane"><div class="cx-inner"><div class="${paneBarClasses("top", "cx-convbar")}"></div><div class="cx-inner cx-tab-body" id="${PANEL}" role="tabpanel" aria-label="${esc(t("tasks.chat.convbar.aria"))}"></div></div></div>`;
    this.bar = pane.querySelector(".cx-convbar") as HTMLElement;
    this.body = pane.querySelector(".cx-tab-body") as HTMLElement;
    this.bar.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest('[data-view="new"]')) this.go({ kind: "new" });
    });
    this.body.addEventListener("click", (e) => this.bodyClick(e));
    this.offChat = events.subscribe(
      CHAT_TOPIC,
      (f) => {
        const ev = f.data as { chat?: ChatInfo } | undefined;
        if (f.type === "chat_created" && ev?.chat?.task_id === host.task.id) void this.loadChats();
      },
      { replay: false },
    );
    void this.load();
  }

  destroy(): void {
    this.destroyed = true;
    this.unmount();
    this.offChat();
    this.pane.innerHTML = "";
  }

  private get draft(): string {
    return readDraft(`task-chat.${this.host.task.id}`);
  }

  private saveDraft(text: string): void {
    saveDraft(`task-chat.${this.host.task.id}`, text);
  }

  private unsentKey(conversation: string): string {
    return `task-chat.${this.host.task.id}.${conversation || "new"}`;
  }

  private unsentView(): View | null {
    const waits = (conversation: string) => unsentOf(this.unsentKey(conversation)).length > 0;
    if (waits("run")) return { kind: "current" };
    const chat = this.chats.find((c) => waits(c.id));
    if (chat) return { kind: "chat", id: chat.id };
    return waits("new") ? { kind: "new" } : null;
  }

  private kept(): Kept[] {
    return this.items.flatMap(({ message: m }) =>
      m
        ? {
            id: m.id,
            text: m.body,
            mine:
              m.role === "user" && (!m.author || !this.viewer || isViewer(m.author, this.viewer)),
          }
        : [],
    );
  }

  private readItems(): Promise<ConvItem[]> {
    return api
      .get<{ items?: ConvItem[] }>(`/tasks/${this.host.task.id}/conversation`)
      .then((data) => data.items ?? []);
  }

  async reload(): Promise<void> {
    await this.load();
  }

  private async load(): Promise<void> {
    let items: ConvItem[];
    try {
      [items, this.viewer] = await Promise.all([
        this.readItems(),
        readViewer(),
        this.loadChats(false),
        draftsReady(),
      ]);
    } catch {
      if (this.destroyed) return;
      if (this.composer || this.conv) {
        toast(t("tasks.chat.load_failed"), "err");
        return;
      }
      this.body.innerHTML = emptyStateHTML({
        size: "sm",
        tone: "danger",
        body: t("tasks.chat.load_failed"),
      });
      return;
    }
    if (this.destroyed) return;
    this.items = items;
    if (!this.opened) {
      this.opened = true;
      if (this.view.kind === "current") this.view = this.unsentView() ?? this.view;
    }
    if (
      this.view.kind === "chat" &&
      !this.chats.some((c) => this.view.kind === "chat" && c.id === this.view.id)
    )
      this.view = { kind: "current" };
    if (this.view.kind === "current" && !this.runs().length && this.chats.length)
      this.view = { kind: "chat", id: this.chats[0].id };
    this.renderBar();
    this.repaint();
  }

  private async loadChats(render = true): Promise<void> {
    const all = await api.get<ChatInfo[]>("/chats").catch(() => null);
    if (all) this.chats = all.filter((c) => c.task_id === this.host.task.id && !c.archived);
    if (render && !this.destroyed) this.renderBar();
  }

  private runs(): ConvItem[] {
    return this.items.filter((it) => it.kind === "run" && it.run_id);
  }

  private renderBar(): void {
    const runs = this.runs();
    const last = runs.at(-1);
    const v = this.view;
    const items: TabItem[] = [];
    const add = (item: TabItem) => items.push({ ...item, panelId: PANEL });
    if (last) {
      const label = [last.stage ? this.host.stageLabel(last.stage) : "", last.agent ?? ""]
        .filter(Boolean)
        .join(" · ");
      add({ id: "current", label, avatar: chatAvatar(last.agent ?? "", last.live) });
    }
    for (const c of this.chats)
      add({
        id: `chat:${c.id}`,
        label: t("tasks.chat.convbar.chat", { agent: c.agent_type }),
        avatar: chatAvatar(c.agent_type),
      });
    if (runs.length > 1)
      add({ id: "past", label: t("tasks.chat.convbar.past", { count: runs.length - 1 }) });
    const active = v.kind === "chat" ? `chat:${v.id}` : v.kind === "new" ? null : v.kind;
    const had = this.bar.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset
      : null;
    const list = items.length
      ? tabsHTML({
          variant: "pill",
          items,
          active,
          label: t("tasks.chat.convbar.aria"),
          idPrefix: "task-chat-",
        })
      : "";
    this.bar.innerHTML =
      list +
      buttonHTML({
        variant: "ghost",
        icon: "plus",
        label: t("tasks.chat.convbar.new"),
        attrs: { "data-view": "new", "aria-pressed": String(v.kind === "new") },
      });
    const tablist = this.bar.querySelector<HTMLElement>("[role=tablist]");
    if (tablist) bindTabs(tablist, { onChange: (id) => this.go(this.viewOf(id)) });
    if (had?.tab)
      this.bar.querySelector<HTMLElement>(`[data-tab="${CSS.escape(had.tab)}"]`)?.focus();
    else if (had?.view) this.bar.querySelector<HTMLElement>("[data-view]")?.focus();
  }

  private viewOf(tab: string): View {
    if (tab.startsWith("chat:")) return { kind: "chat", id: tab.slice(5) };
    return { kind: tab === "past" ? "past" : "current" };
  }

  private go(v: View): void {
    this.view = v;
    this.renderBar();
    this.show();
  }

  private dropFeed(): void {
    for (const off of this.offs) off();
    this.offs = [];
    this.feed?.remove();
    this.feed = null;
  }

  private unmount(): void {
    this.dropFeed();
    this.conv?.destroy();
    this.conv = null;
    this.composer?.destroy();
    this.composer = null;
    this.outbox?.destroy();
    this.outbox = null;
    this.body.innerHTML = "";
  }

  private show(): void {
    this.unmount();
    this.paint();
  }

  private repaint(): void {
    const v = this.view;
    if (this.conv && (v.kind === "new" || (v.kind === "chat" && this.conv.chat?.id === v.id)))
      return;
    if (this.conv || v.kind === "chat" || v.kind === "new") this.unmount();
    else this.dropFeed();
    this.paint();
  }

  private paint(): void {
    const v = this.view;
    if (v.kind === "chat") {
      const chat = this.chats.find((c) => c.id === v.id);
      if (chat) return this.mountChat(chat);
    }
    if (v.kind === "new") return void this.mountNew();
    const runs = this.runs();
    if (!runs.length) {
      this.mountFeed();
      this.addHTML(emptyStateHTML({ size: "sm", bodyHTML: t("tasks.chat.empty_html") }));
      this.mountRunComposer(null);
      return;
    }
    if (v.kind === "past") return this.mountPast(runs.slice(0, -1));
    this.mountCurrent(runs[runs.length - 1]);
  }

  private mountFeed(): HTMLElement {
    const feed = document.createElement("div");
    feed.className = "cx-feed";
    feed.setAttribute("role", "log");
    this.body.prepend(feed);
    this.feed = feed;
    return feed;
  }

  private addHTML(html: string): void {
    this.feed?.insertAdjacentHTML("beforeend", html);
  }

  private sepHTML(run: ConvItem): string {
    const when = run.at ? fmtDateClock(run.at, "short") : "";
    const parts = [run.stage ? this.host.stageLabel(run.stage) : "", run.agent ?? "", when];
    return messageHTML({ role: "system", text: parts.filter(Boolean).join(" · ") });
  }

  private messageHTML(m: ConvMessage): string {
    if (m.delivery === "steered") return "";
    if (m.role === "system") return messageHTML({ role: "system", text: m.body });
    const agent = m.agent ?? t("tasks.chat.agent_fallback");
    let note = "";
    if (m.delivery === "chat" && m.chat_id)
      note = buttonHTML({
        variant: "link",
        label: t("tasks.chat.answers_in_chat", { agent }),
        attrs: { "data-tt": "open-chat", "data-id": m.chat_id },
      });
    else if (m.delivery === "unreachable")
      note = `${esc(t("tasks.chat.unread_note"))} ${buttonHTML({ variant: "link", label: t("tasks.chat.to_comments"), attrs: { "data-tt": "to-comment", "data-id": m.id } })}`;
    else if (m.delivery === "mention") note = esc(t("tasks.chat.answers_in_comments", { agent }));
    return chatUserHTML({ text: m.body, at: m.created_at, id: m.id, noteHTML: note });
  }

  private mountCurrent(run: ConvItem): void {
    const feed = this.mountFeed();
    const runs = this.runs();
    const prev = runs.length > 1 ? runs[runs.length - 2] : null;
    const from = prev ? this.items.indexOf(prev) + 1 : 0;
    for (const it of this.items.slice(from)) {
      if (it === run) {
        this.addHTML(this.sepHTML(run));
        this.followRun(run, feed, true);
      } else if (it.kind === "message" && it.message) this.addHTML(this.messageHTML(it.message));
    }
    this.mountRunComposer(run);
    feed.scrollTop = feed.scrollHeight;
  }

  private mountPast(runs: ConvItem[]): void {
    const feed = this.mountFeed();
    for (const run of [...runs].reverse()) {
      const turns = run.turns ? t("tasks.chat.run_turns", { count: run.turns }) : "";
      const when = fmtDateClock(run.at, "short");
      const label = [run.stage ? this.host.stageLabel(run.stage) : "", run.agent ?? "", when, turns]
        .filter(Boolean)
        .join(" · ");
      const box = chatEl(
        chatStepsHTML({
          leadHTML: chatAvatarHTML(run.agent ?? "", { size: "xs" }),
          summaryHTML: esc(label),
          bodyHTML: "",
        }),
      );
      const details = box.querySelector("details") as HTMLDetailsElement;
      details.addEventListener("toggle", () => {
        if (!details.open || details.dataset.loaded) return;
        details.dataset.loaded = "1";
        this.followRun(run, details.querySelector(".cx-steps-body") as HTMLElement, false);
      });
      feed.appendChild(box);
    }
    this.mountRunComposer(runs.at(-1) ?? null, true);
  }

  private followRun(run: ConvItem, into: HTMLElement, current: boolean): void {
    const live = !!run.live && current;
    const view = new LiveTurn({
      agent: run.agent ?? "",
      live,
      answer: true,
      open: live,
      startedAt: Date.parse(run.at) || Date.now(),
      md,
      onStop: live ? () => void this.stopRun() : undefined,
      onChange: () => {
        if (this.feed && current) this.feed.scrollTop = this.feed.scrollHeight;
      },
    });
    into.appendChild(view.el);
    const off = events.subscribe(logsTopic(run.run_id ?? ""), (f) => {
      if (f.type === FRAME_RESET) return;
      if (f.type === FRAME_END || f.type === FRAME_ERROR) {
        view.queueEnd(() => {
          view.finishReplay();
          if (live) void this.host.refresh();
        });
        return;
      }
      if (f.type === FRAME_WAITING) return view.settle();
      if (f.type === "line") view.queue(String(f.data ?? ""));
    });
    this.offs.push(() => {
      off();
      view.destroy();
    });
  }

  private mountRunComposer(run: ConvItem | null, past = false): void {
    const agent = run?.agent ?? "";
    const live = !!run?.live && !past;
    const placeholder = !agent
      ? t("tasks.chat.placeholder_none")
      : live
        ? t("tasks.chat.placeholder_live", { agent })
        : t("tasks.chat.placeholder_resume", { agent });
    const composer = (this.composer ??= this.newRunComposer());
    composer.setAgent(agent, live ? t("tasks.chat.agent_running", { agent }) : agent);
    composer.setPickable(!!agent);
    composer.setPlaceholder(placeholder);
    composer.setLive(live);
    this.outbox?.settle(this.kept());
  }

  private newRunComposer(): ChatComposer {
    const composer: ChatComposer = new ChatComposer({
      agent: "",
      workspace: this.host.task.workspace_id,
      pickAgent: true,
      started: true,
      commands: [],
      placeholder: "",
      value: this.draft,
      onSubmit: (text, _refs, mode) =>
        outbox.submit(text, (left, key) => this.converse(left, mode, key)),
      onAgent: (type) => void this.openChatWith(type),
      onInput: (text) => {
        this.saveDraft(text);
        outbox.typed(text);
      },
      onSettled: () => outbox.returned(),
      onDiscard: () => outbox.discard(),
    });
    const outbox: Outbox = new Outbox({
      key: this.unsentKey("run"),
      box: composer,
      known: () => this.kept(),
      read: async () => {
        this.items = await this.readItems();
        return this.kept();
      },
      onArrived: () => void this.load(),
    });
    this.outbox = outbox;
    composer.mount(this.body);
    return composer;
  }

  private mountChat(chat: ChatInfo): void {
    this.conv = new ChatConversation(this.body, {
      chat,
      agent: chat.agent_type,
      workspace: chat.workspace_id,
      commands: [],
      draft: this.draft,
      onDraft: (text) => this.saveDraft(text),
      unsentKey: (id) => this.unsentKey(id),
      onAgent: (type) => void this.openChatWith(type),
    });
    void this.conv.load();
  }

  private async mountNew(): Promise<void> {
    const agents = await loadChatAgents(this.host.task.workspace_id);
    if (this.destroyed || this.view.kind !== "new" || this.conv) return;
    const pick =
      agents.find((a) => a.type === lastAgent() && agentReady(a))?.type ??
      agents.find(agentReady)?.type ??
      (agents.length ? agents[0].type : "");
    let agent = pick;
    const conv: ChatConversation = new ChatConversation(this.body, {
      chat: null,
      agent: pick,
      workspace: this.host.task.workspace_id,
      commands: [],
      draft: this.draft,
      onDraft: (text) => this.saveDraft(text),
      unsentKey: (id) => this.unsentKey(id),
      onAgent: (type) => {
        agent = type;
        rememberAgent(type);
      },
      createChat: () => this.createChat(agent),
      onCreated: (c) => {
        if (!this.chats.some((x) => x.id === c.id)) this.chats.push(c);
        if (this.conv === conv) this.view = { kind: "chat", id: c.id };
        if (!this.destroyed) this.renderBar();
      },
    });
    this.conv = conv;
    void conv.load();
    if (conv.text) conv.focus();
    else conv.insertToken("@");
  }

  private async createChat(agent: string): Promise<ChatInfo | null> {
    if (!agent) return null;
    try {
      const c = await api.post<ChatInfo>("/chats", {
        agent_type: agent,
        task_id: this.host.task.id,
      });
      rememberAgent(agent);
      return { ...c, status: c.status };
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t("chat.errors.offline_create"), "err");
      return null;
    }
  }

  private async openChatWith(type: string): Promise<void> {
    const have = this.chats.find((c) => c.agent_type === type);
    if (have) return this.go({ kind: "chat", id: have.id });
    const c = await this.createChat(type);
    if (!c) return;
    if (!this.chats.some((x) => x.id === c.id)) this.chats.push(c);
    this.go({ kind: "chat", id: c.id });
  }

  private async converse(text: string, mode: SendMode, key: string): Promise<string | null> {
    let res: { delivery: string; detail?: string };
    try {
      res = await api.post(
        `/tasks/${this.host.task.id}/converse`,
        { text, interrupt: mode === "steer" },
        { sendKey: key },
      );
    } catch (e) {
      if (this.destroyed || !this.composer) toast(t("tasks.chat.send_failed"), "err");
      return refusalText(e);
    }
    if (res.detail) toast(res.detail, "info");
    await this.load();
    await this.host.refresh();
    return null;
  }

  private async stopRun(): Promise<void> {
    const ok = await confirmDialog({
      title: t("tasks.chat.stop_title"),
      message: t("tasks.chat.stop_message"),
      confirmLabel: t("chat.live.stop"),
      danger: true,
    });
    if (!ok) return;
    try {
      const list = await api.get<AgentRow[]>("/agents");
      const hit = list.find((a) => a.task_id === this.host.task.id && a.status === "running");
      if (!hit) {
        toast(t("tasks.chat.stop_gone"), "info");
        return;
      }
      await api.post(`/agents/${hit.id}/stop`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t("tasks.chat.send_failed"), "err");
      return;
    }
    await this.host.refresh();
    await this.load();
  }

  private bodyClick(e: Event): void {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-tt]");
    if (!b) return;
    const id = b.dataset.id ?? "";
    if (b.dataset.tt === "open-chat") {
      if (this.chats.some((c) => c.id === id)) return this.go({ kind: "chat", id });
      document.dispatchEvent(new CustomEvent("octopus:open-chat", { detail: { id } }));
      return;
    }
    if (b.dataset.tt === "to-comment") {
      b.disabled = true;
      void api
        .post(`/tasks/${this.host.task.id}/conversation/${id}/to-comment`, {})
        .then(async () => {
          toast(t("tasks.chat.moved_to_comments"), "ok");
          await this.host.refresh();
          await this.load();
        })
        .catch(() => {
          b.disabled = false;
          toast(t("tasks.chat.to_comments_failed"), "err");
        });
    }
  }
}

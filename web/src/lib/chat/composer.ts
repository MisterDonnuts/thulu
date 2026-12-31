import { t } from "../../i18n";
import { chordText, MOD_KEY } from "../shortcuts";
import { unsentText } from "../task-composer";
import {
  bindMenu,
  buttonHTML,
  calloutHTML,
  composerHTML,
  composerParts,
  esc,
  growComposer,
  icoSvg,
  kbdHTML,
  menuHTML,
  noteHTML,
  openPicker,
  tagHTML,
  type MenuHandle,
  type PickerHandle,
  type PickerItem,
} from "../ui";
import { chatAvatarHTML, chatEl, chatShortID, chatStateBadge, chatTaskChipHTML } from "../chat-ui";
import {
  agentReady,
  loadChatAgents,
  loadTaskPicks,
  mcpNames,
  rankTasks,
  type ChatAgentInfo,
  type TaskPick,
} from "./data";
import { joinDrafts } from "./unsent";

export type SendMode = "" | "queue" | "steer";

export interface ComposerCommand {
  id: string;
  word: string;
  title: string;
  sub: string;
}

export interface QueuedChip {
  id: string;
  text: string;
  author?: string;
}

export interface ChatComposerOptions {
  agent: string;
  agentLabel?: string;
  workspace?: string;
  pickAgent: boolean;
  started: boolean;
  commands: ComposerCommand[];
  placeholder: string;
  livePlaceholder?: string;
  value?: string;
  onSubmit: (text: string, refs: string[], mode: SendMode) => Promise<boolean> | boolean;
  onAgent?: (type: string) => void;
  onCommand?: (id: string) => void;
  onTask?: (task: TaskPick) => void;
  onUnqueue?: (id: string) => void;
  onInput?: (text: string) => void;
  onSettled?: () => void;
  onDiscard?: () => void;
  sendMode?: "steer";
  plain?: boolean;
}

interface Pop {
  kind: "task" | "agent" | "cmd";
  start: number;
  typed: boolean;
}

type PopSource = Pick<Parameters<typeof openPicker>[1], "label" | "items" | "hint" | "empty">;

const MAX_LINES = 8;
const TASK_ROWS = 6;

export class ChatComposer {
  readonly form: HTMLFormElement;
  readonly hint: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly opts: ChatComposerOptions;
  private readonly input: HTMLTextAreaElement;
  private readonly chips: HTMLElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly queueWrap: HTMLElement | null;
  private readonly sendMenu: MenuHandle | null;
  private readonly life = new AbortController();
  private pickBtn: HTMLButtonElement | null = null;
  private pop: Pop | null = null;
  private picker: PickerHandle | null = null;
  private live = false;
  private busy = false;
  private gone = false;
  private inFlight = "";
  private refs: string[] = [];
  private queued: QueuedChip[] = [];
  private agent: string;

  constructor(opts: ChatComposerOptions) {
    this.opts = opts;
    this.agent = opts.agent;
    const icon = (name: string, label: string, attrs: Record<string, string>) =>
      buttonHTML({ iconOnly: true, variant: "ghost", size: "sm", icon: name, label, attrs });
    const pick = opts.pickAgent
      ? buttonHTML({
          variant: "ghost",
          size: "sm",
          label: "",
          title: t("chat.composer.agent_pick"),
          attrs: { "data-cx": "pick", "aria-haspopup": "listbox", "aria-expanded": "false" },
        })
      : "";
    const hash = opts.plain ? "" : icon("hash", t("chat.composer.hash"), { "data-cx": "hash" });
    const queue =
      opts.sendMode === "steer"
        ? ""
        : `<span class="cx-queue" hidden>${buttonHTML({
            type: "submit",
            size: "sm",
            variant: "primary",
            label: t("chat.composer.queue"),
            attrs: { "data-cx": "queue" },
          })}${icon("chevron-down", t("chat.composer.send_options"), { "data-cx": "send-menu" })}</span>`;
    this.form = chatEl(
      composerHTML({
        variant: "chat",
        rows: 1,
        label: t("chat.composer.label"),
        submitLabel: t("chat.composer.send"),
        submitTitle: t("chat.composer.send"),
        submitAttrs: { "data-cx": "send" },
        cls: "cx-composer",
        attrs: { autocomplete: "off" },
        extraHTML: `${pick}${hash}<span class="cx-hints"></span>${queue}`,
      }),
    ) as HTMLFormElement;
    this.form.insertAdjacentHTML("afterbegin", `<div class="cx-composer-chips"></div>`);
    const { form } = this;
    const parts = composerParts(form);
    this.input = parts.input as HTMLTextAreaElement;
    this.pickBtn = form.querySelector("[data-cx=pick]");
    this.sendBtn = parts.submit as HTMLButtonElement;
    this.chips = form.querySelector(".cx-composer-chips") as HTMLElement;
    this.hint = form.querySelector(".cx-hints") as HTMLElement;
    this.queueWrap = form.querySelector(".cx-queue");
    this.sendMenu = this.queueWrap && this.mountSendMenu(this.queueWrap);
    this.notice = document.createElement("div");
    this.notice.className = "cx-banner";
    this.notice.hidden = true;
    this.notice.addEventListener("click", (e) => {
      if (!(e.target as HTMLElement).closest("[data-cx=discard]")) return;
      this.opts.onDiscard?.();
      this.input.focus();
    });
    this.input.value = opts.value ?? "";
    this.renderPick(opts.agentLabel);
    this.renderSend();
    this.renderHint();
    this.grow();

    this.input.addEventListener("input", () => {
      this.changed();
      this.detect();
    });
    this.input.addEventListener("keydown", (e) => this.keydown(e));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submit(this.enterMode());
    });
    form.addEventListener("click", (e) => this.click(e));
  }

  mount(parent: HTMLElement): void {
    parent.append(this.notice, this.form);
  }

  destroy(): void {
    if (this.inFlight) this.opts.onInput?.(this.unsent());
    this.gone = true;
    this.closePop();
    this.sendMenu?.close(false);
    this.life.abort();
    this.notice.remove();
    this.form.remove();
  }

  get value(): string {
    return this.input.value;
  }

  set value(v: string) {
    this.input.value = v;
    this.changed();
  }

  giveBack(text: string): void {
    const now = this.input.value;
    if (now.trim()) this.input.setRangeText(joinDrafts(text, now).slice(0, -now.length), 0, 0);
    else this.input.value = text;
    this.changed();
  }

  get sending(): boolean {
    return this.busy;
  }

  sendInstead(text: string): void {
    const now = this.input.value.trimStart();
    if (now.startsWith(this.inFlight)) this.input.value = text + now.slice(this.inFlight.length);
    this.inFlight = text;
    this.changed();
  }

  setUnsent(error: string | null): void {
    this.notice.hidden = error === null;
    this.notice.innerHTML =
      error === null
        ? ""
        : calloutHTML({
            tone: "danger",
            icon: "alert",
            title: t("chat.unsent.title"),
            body: error,
            actionsHTML: buttonHTML({
              size: "sm",
              label: t("chat.unsent.discard"),
              attrs: { "data-cx": "discard" },
            }),
            attrs: { role: "alert" },
          });
  }

  focus(): void {
    this.input.focus();
    const n = this.input.value.length;
    this.input.setSelectionRange(n, n);
  }

  setAgent(type: string, label?: string): void {
    this.agent = type;
    this.renderPick(label);
  }

  setPickable(on: boolean): void {
    if (this.pickBtn) this.pickBtn.hidden = !on;
  }

  setStarted(started: boolean): void {
    this.opts.started = started;
  }

  setPlaceholder(text: string): void {
    this.opts.placeholder = text;
    this.renderPlaceholder();
  }

  setLive(live: boolean): void {
    if (this.live === live) return;
    this.live = live;
    this.renderSend();
    this.renderHint();
    this.renderPlaceholder();
  }

  setDisabled(disabled: boolean): void {
    this.input.disabled = disabled;
    this.form.querySelectorAll<HTMLButtonElement>("button").forEach((b) => (b.disabled = disabled));
  }

  setQueue(items: readonly QueuedChip[]): void {
    this.queued = this.opts.sendMode === "steer" ? [] : [...items];
    this.renderChips();
  }

  addRef(task: TaskPick): void {
    if (!this.refs.includes(task.id)) this.refs.push(task.id);
    this.renderChips();
  }

  insertToken(ch: "#" | "@" | "/"): void {
    const v = this.input.value;
    this.input.value = v + (v && !v.endsWith(" ") ? " " : "") + ch;
    this.focus();
    this.detect();
  }

  private renderPick(label?: string): void {
    if (!this.pickBtn) return;
    this.pickBtn.innerHTML = `${chatAvatarHTML(this.agent, { size: "xs" })}<span class="cx-pick-name truncate">${esc(label ?? this.agent)}</span>${icoSvg("chevron-down", { size: "sm" })}`;
  }

  private renderPlaceholder(): void {
    const queues = this.live && this.opts.sendMode !== "steer";
    this.input.placeholder =
      queues && this.opts.livePlaceholder ? this.opts.livePlaceholder : this.opts.placeholder;
  }

  enterMode(): SendMode {
    if (!this.live) return "";
    return this.opts.sendMode === "steer" ? "steer" : "queue";
  }

  private renderSend(): void {
    const queues = this.live && this.opts.sendMode !== "steer";
    if (this.queueWrap) this.queueWrap.hidden = !queues;
    this.sendBtn.hidden = queues;
    if (!queues) this.sendMenu?.close(false);
    this.renderPlaceholder();
  }

  private mountSendMenu(wrap: HTMLElement): MenuHandle {
    const steer = chordText([MOD_KEY, "↵"]);
    wrap.insertAdjacentHTML(
      "beforeend",
      menuHTML(
        [
          {
            title: t("chat.composer.queue"),
            sub: t("chat.composer.queue_sub"),
            attrs: { "data-mode": "queue" },
          },
          {
            title: t("chat.composer.steer"),
            sub: t("chat.composer.steer_sub", { keys: steer }),
            attrs: { "data-mode": "steer" },
          },
        ],
        { label: t("chat.composer.send_options"), floating: true },
      ),
    );
    return bindMenu(
      wrap.querySelector("[role=menu]") as HTMLElement,
      wrap.querySelector("[data-cx=send-menu]") as HTMLElement,
      {
        onSelect: (item) => void this.submit(item.dataset.mode === "steer" ? "steer" : "queue"),
        signal: this.life.signal,
      },
    );
  }

  private renderHint(): void {
    this.hint.hidden = !!this.opts.plain || this.opts.sendMode === "steer";
    if (this.hint.hidden) return;
    const keys: Array<[string, string]> = [
      ["#", t("chat.composer.hint_task")],
      ["@", t("chat.composer.hint_agent")],
    ];
    if (this.opts.commands.length) keys.push(["/", t("chat.composer.hint_commands")]);
    if (this.live) keys.push([chordText([MOD_KEY, "↵"]), t("chat.composer.hint_steer")]);
    this.hint.innerHTML = keys
      .map(([key, what]) =>
        noteHTML({ tag: "span", size: "xs", html: `${kbdHTML(key, { size: "sm" })} ${esc(what)}` }),
      )
      .join("");
  }

  private renderChips(): void {
    const queued = this.queued.map((q) =>
      tagHTML(`${t("chat.user.queued")}: ${q.text}`, {
        icon: "clock",
        title: q.text,
        attrs: { "data-queued": q.id },
        removable: { label: t("chat.user.unqueue"), attrs: { "data-cx": "unqueue" } },
      }),
    );
    const refs = this.refs.map((id) =>
      chatTaskChipHTML({ id, title: this.taskTitle(id) }, { short: true, removable: true }),
    );
    this.chips.innerHTML = queued.join("") + refs.join("");
  }

  private taskCache = new Map<string, string>();

  private taskTitle(id: string): string {
    return this.taskCache.get(id) ?? id;
  }

  private unsent(): string {
    const now = this.input.value;
    return this.inFlight ? unsentText(now, this.inFlight) : now;
  }

  private changed(): void {
    this.grow();
    this.opts.onInput?.(this.input.value);
  }

  private grow(): void {
    growComposer(this.input, MAX_LINES);
  }

  private detect(): void {
    const before = this.input.value.slice(0, this.input.selectionStart);
    const m = before.match(/(^|\s)([#@/])([^\s]*)$/);
    if (
      !m ||
      (m[2] === "/" && before.trim() !== "/" + m[3]) ||
      (m[2] === "/" && !this.opts.commands.length)
    ) {
      this.ask++;
      if (this.pop?.typed) this.closePop();
      return;
    }
    const start = before.length - m[3].length - 1;
    if (m[2] === "#") void this.openTasks(m[3], start);
    else if (m[2] === "@") void this.openAgents(m[3], start, true);
    else this.openCommands(m[3], start);
  }

  private closePop(): void {
    this.pop = null;
    this.picker?.close(false);
    this.picker = null;
  }

  private showPop(pop: Pop, q: string, source: PopSource, onPick: (value: string) => void): void {
    if (this.picker?.isOpen() && pop.typed && this.pop?.typed && this.pop.kind === pop.kind) {
      this.pop = pop;
      this.picker.refresh(source.items);
      this.picker.setQuery(q);
      return;
    }
    this.closePop();
    this.pop = pop;
    const handle = openPicker(pop.typed ? this.input : (this.pickBtn ?? this.input), {
      ...source,
      mount: this.form,
      start: true,
      cls: "cx-pop",
      focus: !pop.typed,
      onSelect: (item) => {
        this.pop = pop;
        onPick(item.value);
        this.pop = null;
      },
      onClose: () => {
        if (this.picker !== handle) return;
        this.picker = null;
        this.pop = null;
        this.pickBtn?.setAttribute("aria-expanded", "false");
      },
    });
    this.picker = handle;
    if (pop.kind === "agent") this.pickBtn?.setAttribute("aria-expanded", "true");
  }

  private ask = 0;

  private async openTasks(q: string, start: number): Promise<void> {
    const mine = ++this.ask;
    const picks = await loadTaskPicks();
    if (mine !== this.ask || this.gone) return;
    for (const p of picks) this.taskCache.set(p.id, p.title);
    const badge = (p: TaskPick) =>
      p.status === "blocked"
        ? chatStateBadge("needs_you")
        : p.status === "failed"
          ? chatStateBadge("error", t("chat.pop.task_failed"))
          : p.status === "running"
            ? chatStateBadge("running", t("chat.pop.task_running"))
            : undefined;
    const items = rankTasks(picks, q)
      .slice(0, TASK_ROWS)
      .map((p): PickerItem => ({
        value: p.id,
        label: p.title,
        sub: [p.board, p.stage].filter(Boolean).join(" · "),
        leadHTML: noteHTML({ tag: "span", mono: true, text: "#" + chatShortID(p.id) }),
        badge: badge(p),
        group: q ? t("chat.pop.tasks_query", { q }) : t("chat.pop.tasks"),
        attrs: { "data-task": p.id },
      }));
    this.showPop(
      { kind: "task", start, typed: true },
      q,
      { label: t("chat.pop.tasks"), items: () => items, empty: t("chat.pop.tasks_none") },
      (id) => this.pickTask(id),
    );
  }

  private agentItem(a: ChatAgentInfo, group: string): PickerItem {
    const ready = agentReady(a);
    const lacks = a.prompt_ready ? t("chat.pop.lacks_llm") : t("chat.pop.lacks_prompt");
    const current = a.type === this.agent;
    const meta = [a.engine, a.model, a.effort].filter(Boolean).join(" · ");
    return {
      value: a.type,
      label: a.name,
      labelHTML: `${esc(a.name)} ${noteHTML({ tag: "span", size: "xs", text: meta })}`,
      sub: ready ? a.description : lacks,
      tags: mcpNames(a.mcp),
      leadHTML: chatAvatarHTML(a.type),
      hint: !current && this.opts.started ? t("chat.pop.new_chat") : undefined,
      selected: current,
      disabled: !ready,
      group,
      attrs: { "data-agent": a.type },
    };
  }

  private async openAgents(q: string, start: number, typed: boolean): Promise<void> {
    const mine = ++this.ask;
    const agents = await loadChatAgents(this.opts.workspace);
    if (mine !== this.ask || this.gone) return;
    const ql = q.toLowerCase();
    const match = (a: ChatAgentInfo) =>
      !ql || a.type.toLowerCase().includes(ql) || a.name.toLowerCase().includes(ql);
    const { started } = this.opts;
    const found = q ? t("chat.pop.agents_query", { q }) : "";
    const first = started ? t("chat.pop.agents_current") : t("chat.pop.agents_recent");
    const items = [
      ...agents
        .filter((a) => a.type === this.agent && match(a))
        .map((a) => this.agentItem(a, found || first)),
      ...agents
        .filter((a) => a.type !== this.agent && match(a))
        .map((a) => this.agentItem(a, found || t("chat.pop.agents_workspace"))),
    ];
    this.showPop(
      { kind: "agent", start, typed },
      q,
      {
        label: t("chat.pop.agents"),
        items: () => items,
        empty: t("chat.pop.agents_none"),
        hint:
          started && agents.length > 1
            ? t("chat.pop.switch_note", { agent: this.agent })
            : undefined,
      },
      (type) => this.pickAgent(type),
    );
  }

  private openCommands(q: string, start: number): void {
    this.ask++;
    const items = this.opts.commands
      .filter((c) => !q || c.word.startsWith(q.toLowerCase()))
      .map((c): PickerItem => ({
        value: c.id,
        label: c.title,
        sub: c.sub,
        leadHTML: noteHTML({ tag: "span", mono: true, strong: true, text: "/" + c.word }),
        group: t("chat.pop.commands"),
        attrs: { "data-cmd": c.id },
      }));
    if (!items.length) return this.closePop();
    this.showPop(
      { kind: "cmd", start, typed: true },
      q,
      { label: t("chat.pop.commands"), items: () => items },
      (id) => this.pickCommand(id),
    );
  }

  private replaceToken(text: string): void {
    if (!this.pop?.typed) return;
    const end = this.input.selectionStart;
    const v = this.input.value;
    this.input.value = v.slice(0, this.pop.start) + text + v.slice(end);
    const pos = this.pop.start + text.length;
    this.input.focus();
    this.input.setSelectionRange(pos, pos);
    this.changed();
  }

  private keydown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    if (this.picker?.isOpen() && this.pop?.typed && !(e.key === "Enter" && e.shiftKey)) {
      // i18n-ignore a key name, not a message
      const key = e.key === "Tab" ? new KeyboardEvent("keydown", { key: "Enter" }) : e;
      if (this.picker.keydown(key)) return e.preventDefault();
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const steer = (e.metaKey || e.ctrlKey) && this.live;
      void this.submit(steer ? "steer" : this.enterMode());
    }
  }

  private click(e: Event): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el || !this.form.contains(el)) return;
    if (el.hasAttribute("data-cx-remove")) {
      const id = el.closest<HTMLElement>("[data-task]")?.dataset.task;
      this.refs = this.refs.filter((r) => r !== id);
      return this.renderChips();
    }
    switch (el.dataset.cx ?? "") {
      case "pick":
        if (this.pop?.kind === "agent") this.closePop();
        else void this.openAgents("", 0, false);
        return;
      case "hash":
        return this.insertToken("#");
      case "unqueue": {
        const id = el.closest<HTMLElement>("[data-queued]")?.dataset.queued;
        if (id) this.opts.onUnqueue?.(id);
        return;
      }
      default:
        return;
    }
  }

  private pickTask(id: string): void {
    this.replaceToken("#" + chatShortID(id) + " ");
    void loadTaskPicks().then((picks) => {
      const p = picks.find((x) => x.id === id);
      if (!p) return;
      this.taskCache.set(p.id, p.title);
      this.addRef(p);
      this.opts.onTask?.(p);
    });
  }

  private pickAgent(type: string): void {
    this.replaceToken("");
    if (type === this.agent) return;
    this.opts.onAgent?.(type);
  }

  private pickCommand(id: string): void {
    this.replaceToken("");
    this.opts.onCommand?.(id);
  }

  private async submit(mode: SendMode): Promise<void> {
    const text = this.input.value.trim();
    if (!text || this.busy || this.input.disabled) return;
    this.closePop();
    this.busy = true;
    this.inFlight = text;
    const refs = [...this.refs];
    let sent = false;
    try {
      sent = await this.opts.onSubmit(text, refs, mode);
    } finally {
      this.settle(refs, sent);
    }
  }

  private settle(refs: string[], sent: boolean): void {
    if (sent) this.input.value = this.unsent();
    this.busy = false;
    this.inFlight = "";
    if (this.gone) return;
    if (sent) {
      this.refs = this.refs.filter((r) => !refs.includes(r));
      this.renderChips();
      this.changed();
    }
    this.opts.onSettled?.();
    const at = document.activeElement;
    if (!at || at === document.body || this.form.contains(at)) this.input.focus();
  }
}

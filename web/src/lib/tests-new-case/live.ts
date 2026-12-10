// Nuevo caso while the agent works: its chat, its browser live and the case it films, with a bar
// to pause it and, once the replay without the agent passed, the save section.

import { t } from "../../i18n";
import { ApiError, api } from "../api";
import {
  ChatConversation,
  type ChatEvent,
  type ChatInfo,
  type ChatMsg,
} from "../chat/conversation";
import { apiBase } from "../auth";
import { readingChat } from "../chat/reading";
import { CHAT_TOPIC, events, type Frame } from "../events";
import { getCasePage } from "../tests-api";
import { buttonHTML } from "../ui/button";
import { confirmDialog } from "../ui/confirm";
import { esc } from "../ui/dom";
import { emptyStateHTML } from "../ui/empty";
import { icoSvg } from "../ui/icon";
import { bindTabs, tabsHTML, type TabsHandle } from "../ui/tabs";
import type { Mounted, TestsCtx } from "../tests/context";
import { routeURL } from "../tests/router";
import { errorText, loadingHTML } from "../tests/view-state";
import {
  discardRecording,
  getRecording,
  pauseTurn,
  resumeTurn,
  saveRecording,
  type RecordingView,
  type SaveBody,
  type SaveResult,
} from "./api";
import { emptyModel, reduce, modelFromPage, type CaseModel } from "./case-model";
import { LiveView } from "./live-view";
import { SaveSection, savedHTML } from "./save";

const POLL_MS = 3000;
const LIVE_RETRY_MS = 5000;
const WHAT_MAX = 80;
// The least room left under the panels; the page's own bottom padding counts when it is larger.
const FIT_GAP_PX = 12;

const ACTIVITY_KEYS: Record<string, string> = {
  browser_navigate: "tests.new.activity.browser_navigate",
  browser_go_back: "tests.new.activity.browser_go_back",
  browser_click: "tests.new.activity.browser_click",
  browser_type: "tests.new.activity.browser_type",
  browser_select: "tests.new.activity.browser_select",
  browser_scroll: "tests.new.activity.browser_scroll",
  browser_hover: "tests.new.activity.browser_hover",
  browser_press_key: "tests.new.activity.browser_press_key",
  browser_run_script: "tests.new.activity.browser_run_script",
};

function cut(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > WHAT_MAX ? `${one.slice(0, WHAT_MAX - 1)}…` : one;
}

// What the bar says for an action outside a take: "Toca Guardar".
export function activityText(tool: string, what: string): string {
  const key = ACTIVITY_KEYS[tool];
  return key ? t(key, { what: cut(what) }) : t("tests.new.activity.other");
}

type Tab = "chat" | "browser" | "case";

export type BarState =
  | { kind: "replaying" }
  | { kind: "working"; text: string }
  | { kind: "reporting"; seconds: number }
  | { kind: "paused" }
  | { kind: "passed"; seconds: number }
  | { kind: "failed"; reason: string }
  | { kind: "idle" };

// One line over the browser, by priority: the replay, the agent's turn, a pause, the replay's
// verdict, waiting. Once a take of this turn finished (awaiting names the replay from before it),
// its own replay passed and no browser action came since, the agent is writing its report: the bar
// says so, with no stale step and no Pausar that would cut the report.
export function barState(o: {
  rec: RecordingView | null;
  running: boolean;
  paused: boolean;
  activity: string;
  awaiting: string | null;
}): BarState {
  const replay = o.rec?.replay;
  if (replay && (replay.status === "queued" || replay.status === "running"))
    return { kind: "replaying" };
  const run = replay?.current ? replay.run : null;
  const seconds = Math.max(1, Math.round((run?.duration_ms ?? 0) / 1000));
  if (o.running) {
    const own = o.awaiting !== null && (replay?.batch_id ?? "") !== o.awaiting;
    if (own && run?.outcome === "pass" && !o.activity) return { kind: "reporting", seconds };
    return { kind: "working", text: o.activity || t("tests.new.bar.working") };
  }
  if (o.paused) return { kind: "paused" };
  if (run?.outcome === "pass") return { kind: "passed", seconds };
  if (run?.outcome) {
    const f = (run.failures ?? []).at(0);
    return { kind: "failed", reason: f ? f.error || f.label : "" };
  }
  return { kind: "idle" };
}

// Whether to read the recording again in POLL_MS. While its replay is queued or running, yes. After
// a take finished and while the agent's turn still runs, the agent is saving it and its tool waits
// on the replay: keep looking until the recording names a replay other than the one it named when
// the take finished (awaiting), so the bar shows the replay as it happens.
export function pollWanted(
  rec: RecordingView | null,
  running: boolean,
  awaiting: string | null,
): boolean {
  const s = rec?.replay?.status;
  if (s === "queued" || s === "running") return true;
  return running && awaiting !== null && (rec?.replay?.batch_id ?? "") === awaiting;
}

function barHTML(s: BarState): string {
  let text: string;
  let busy = false;
  let action = "";
  switch (s.kind) {
    case "replaying":
      text = t("tests.new.bar.replaying");
      busy = true;
      break;
    case "working":
      text = s.text;
      busy = true;
      action = buttonHTML({
        label: t("tests.new.bar.pause"),
        size: "sm",
        attrs: { "data-bar": "pause" },
      });
      break;
    case "paused":
      text = t("tests.new.bar.paused");
      action = buttonHTML({
        label: t("tests.new.bar.resume"),
        size: "sm",
        variant: "primary",
        attrs: { "data-bar": "resume" },
      });
      break;
    case "reporting":
      text = t("tests.new.bar.reporting", { s: s.seconds });
      busy = true;
      break;
    case "passed":
      text = t("tests.new.bar.passed", { s: s.seconds });
      break;
    case "failed":
      text = s.reason
        ? t("tests.new.bar.failed", { reason: s.reason })
        : t("tests.new.bar.failed_plain");
      break;
    case "idle":
      text = t("tests.new.bar.idle");
  }
  const spin = busy ? `<i class="tnc-spin" aria-hidden="true"></i>` : "";
  return `<p class="tnc-bar-text" role="status">${spin}<span>${esc(text)}</span></p>${action}`;
}

const CHECK_KINDS = new Set(["verify", "a11y"]);

export function caseHTML(m: CaseModel, replayed: boolean): string {
  let n = 0;
  // A check on camera shows under "Pasa si", never as a numbered step.
  const doingCheck = m.doing && CHECK_KINDS.has(m.doing.kind) ? m.doing : null;
  const doing = doingCheck ? null : m.doing;
  const steps = m.steps.length
    ? m.steps
        .map((s) => {
          const num = s.dropped ? "" : String(++n);
          const hidden = s.dropped
            ? `<span class="visually-hidden"> (${esc(t("tests.new.case.dropped"))})</span>`
            : "";
          return `<li class="tnc-step${s.dropped ? " tnc-step-drop" : ""}"><span class="tnc-step-n">${num}</span><span class="tnc-step-tx">${esc(s.label)}${hidden}</span></li>`;
        })
        .join("") +
      (doing && !m.steps.some((s) => s.index === doing.index)
        ? `<li class="tnc-step tnc-step-doing"><span class="tnc-step-n">${n + 1}</span><span class="tnc-step-tx">${esc(doing.label)}</span></li>`
        : "")
    : doing
      ? `<li class="tnc-step tnc-step-doing"><span class="tnc-step-n">1</span><span class="tnc-step-tx">${esc(doing.label)}</span></li>`
      : "";
  const stepsBody = steps
    ? `<ol class="tnc-steps">${steps}</ol>`
    : `<p class="tnc-empty">${esc(t("tests.new.case.steps_empty"))}</p>`;
  const checkRows = m.checks.map((c) => {
    const bad = c.pass === false;
    const mark = bad ? icoSvg("x", { size: "sm" }) : icoSvg("check", { size: "sm" });
    const state = esc(bad ? t("tests.new.case.check_bad") : t("tests.new.case.check_ok"));
    return `<li class="tnc-check${bad ? " tnc-check-bad" : ""}"><span class="tnc-check-mark">${mark}<span class="visually-hidden">${state}: </span></span><span>${esc(c.label)}</span></li>`;
  });
  if (doingCheck && !m.checks.some((c) => c.index === doingCheck.index)) {
    checkRows.push(
      `<li class="tnc-check tnc-check-doing"><span class="tnc-check-mark" aria-hidden="true"></span><span>${esc(doingCheck.label)}</span></li>`,
    );
  }
  const checks = checkRows.length
    ? `<ul class="tnc-checks">${checkRows.join("")}</ul>`
    : `<p class="tnc-empty">${esc(t("tests.new.case.checks_empty"))}</p>`;
  const title = m.title
    ? `<p class="tnc-ttl">${esc(m.title)}</p>`
    : `<p class="tnc-ttl tnc-empty">${esc(t("tests.new.case.title_empty"))}</p>`;
  const rep = replayed
    ? `<p class="tnc-rep">${icoSvg("check", { size: "sm" })}${esc(t("tests.new.case.replayed"))}</p>`
    : "";
  return (
    `<h2 class="tnc-h4">${esc(t("tests.new.case.title"))}</h2>${title}` +
    `<h2 class="tnc-h4">${esc(t("tests.new.case.steps"))}</h2>${stepsBody}` +
    `<h2 class="tnc-h4">${esc(t("tests.new.case.checks"))}</h2>${checks}${rep}`
  );
}

function shellHTML(): string {
  const tabs = tabsHTML({
    label: t("tests.new.live.panels"),
    idPrefix: "tnc-",
    items: [
      { id: "chat", label: t("tests.new.live.tab_chat") },
      { id: "browser", label: t("tests.new.live.tab_browser") },
      { id: "case", label: t("tests.new.live.tab_case") },
    ],
    active: "browser",
    cls: "tnc-tabs",
  });
  return (
    `<div class="tnc-top"><div class="tnc-top-text"><h1 class="tnc-h1">${esc(t("tests.new.title"))}</h1><span class="tnc-ctx" data-ctx></span></div>` +
    buttonHTML({ label: t("tests.new.live.close"), attrs: { "data-close": "" } }) +
    `</div>${tabs}` +
    `<div class="tnc-grid" data-tab="browser">` +
    `<section class="tnc-chat" aria-label="${esc(t("tests.new.live.tab_chat"))}"></section>` +
    `<section class="tnc-browser" aria-label="${esc(t("tests.new.live.tab_browser"))}"><div class="tnc-bar" data-bar-host></div><div class="tnc-vp" data-vp></div></section>` +
    `<section class="tnc-case" aria-label="${esc(t("tests.new.live.tab_case"))}"><div class="tnc-case-body" data-case aria-live="polite"></div><div class="tnc-save" data-save hidden></div></section>` +
    `</div>`
  );
}

const narrow = (): boolean => window.matchMedia("(max-width: 820px)").matches;

const px = (v: string): number => parseFloat(v) || 0;

// What lies under the grid down to the end of the page: its own bottom margin and the bottom
// padding, border and margin of every box around it (the page pads 48 px under #tp-main).
function spaceBelow(el: HTMLElement): number {
  let sum = 0;
  for (let n: HTMLElement | null = el; n && n !== document.documentElement; n = n.parentElement) {
    const cs = getComputedStyle(n);
    sum += px(cs.marginBottom);
    if (n !== el) sum += px(cs.paddingBottom) + px(cs.borderBottomWidth);
  }
  return sum;
}

// The grid's height so that it ends inside the window: from its top (in the document) to the
// window's bottom, less what the page puts under it, and never less than FIT_GAP_PX of room.
export function fitHeight(viewport: number, top: number, below: number): number {
  return Math.floor(viewport - top - Math.max(FIT_GAP_PX, below));
}

// A turn stopped by Pausar leaves a canceled assistant message as the chat's last one; reopening
// the recording reads it back so the bar offers Seguir again.
export function pausedFrom(last: readonly ChatMsg[] | unknown): boolean {
  if (!Array.isArray(last) || !last.length) return false;
  const m = last.at(-1) as ChatMsg;
  return m.role === "assistant" && m.metadata?.canceled === "true";
}

export function mountLive(host: HTMLElement, ctx: TestsCtx, recordingId: string): Mounted {
  const signal = ctx.signal;
  host.innerHTML = loadingHTML("case");
  let rec: RecordingView | null = null;
  let chat: ChatInfo | null = null;
  let conv: ChatConversation | null = null;
  let live: LiveView | null = null;
  let tabs: TabsHandle | null = null;
  let save: SaveSection | null = null;
  let model: CaseModel = emptyModel();
  let pageModel: CaseModel | null = null;
  let pageFor = "";
  let filmingAgain = false;
  let running = false;
  let paused = false;
  let pausing = false;
  let activity = "";
  // The take's entry whose label the bar shows (step_start); its step, check or failure ends it.
  let activityStep: number | null = null;
  // The replay the recording named when the last take finished (see pollWanted); null otherwise.
  let awaiting: string | null = null;
  let saved: SaveResult | null = null;
  let pollTimer = 0;
  let retryTimer = 0;
  let destroyed = false;
  // Read through a call: an await in between can flip it.
  const gone = (): boolean => destroyed;
  let sawSave = false;
  const offs: Array<() => void> = [];

  const $ = <T extends HTMLElement>(sel: string) => host.querySelector<T>(sel);

  function showTab(id: string): void {
    const grid = $(".tnc-grid");
    if (grid) grid.dataset.tab = id;
    if (id === "chat") conv?.revealed();
    fitGrid();
  }

  function setTab(id: Tab): void {
    showTab(id);
    tabs?.select(id);
  }

  // The panels fill the window below the page head, whatever the head's height (a phone wraps the
  // crumbs and the top line): a fixed calc() left the save button and the composer out of view.
  function fitGrid(): void {
    const grid = $(".tnc-grid");
    if (!grid) return;
    const top = grid.getBoundingClientRect().top + window.scrollY;
    const h = fitHeight(window.innerHeight, top, spaceBelow(grid));
    if (h > 0) grid.style.setProperty("--tnc-fit", `${h}px`);
  }

  function goneHTML(): string {
    return emptyStateHTML({
      size: "block",
      icon: "box",
      title: t("tests.new.errors.gone"),
      body: t("tests.new.errors.gone_body"),
      action: {
        label: t("tests.new.errors.back"),
        href: routeURL({ project: ctx.projectId, tab: "library" }),
      },
    });
  }

  function paintCtx(): void {
    const el = $("[data-ctx]");
    if (!el || !rec) return;
    const env = rec.recording.environment?.label ?? "";
    const account = rec.recording.account_label || t("tests.new.prescreen.no_account");
    el.textContent = env ? t("tests.new.live.context", { env, account }) : account;
    fitGrid();
  }

  function paintBar(): void {
    const el = $("[data-bar-host]");
    if (el) el.innerHTML = barHTML(barState({ rec, running, paused, activity, awaiting }));
  }

  function replayPassed(): boolean {
    const r = rec?.replay;
    return !!(r?.current && r.run?.outcome === "pass");
  }

  function shownModel(): CaseModel {
    if (pageModel && !filmingAgain) return pageModel;
    return model;
  }

  function paintCase(): void {
    const el = $("[data-case]");
    if (el) el.innerHTML = caseHTML(shownModel(), replayPassed() && !filmingAgain);
    paintPoster();
  }

  // Once no turn runs, the replay's poster stands in for the last screen when no frame came this
  // visit (the live view ignores it once it drew one).
  function paintPoster(): void {
    const id = rec?.replay?.run?.poster_id;
    if (!live || !id || running) return;
    live.showPoster(`${apiBase()}/evidence/artifacts/${encodeURIComponent(id)}`);
  }

  function paintSave(): void {
    const el = $<HTMLElement>("[data-save]");
    if (!el || !rec) return;
    if (saved || rec.recording.status === "saved" || rec.case.state === "library") {
      const key = saved?.case.key ?? rec.case.key;
      el.hidden = false;
      el.innerHTML = savedHTML(
        key,
        saved?.runs ?? null,
        routeURL({ project: ctx.projectId, view: "case", caseRef: key }),
        !saved && rec.case.state === "archived",
      );
      return;
    }
    if (!rec.can_save.allowed || !rec.proposal || filmingAgain) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    save ??= new SaveSection(el, {
      projectId: ctx.projectId === "none" ? "" : ctx.projectId,
      canSave: ctx.canWrite && ctx.isPerson,
      blockedReason: !ctx.canWrite ? t("tests.common.viewer") : t("tests.common.person_only"),
      onSave: (body) => doSave(body),
      signal,
    });
    save.show(rec.proposal);
    if (!sawSave) {
      sawSave = true;
      setTab("case");
    }
  }

  async function loadPage(): Promise<void> {
    if (!rec?.case.has_take) return;
    const stamp = `${rec.case.id}|${rec.case.take_updated_at ?? ""}`;
    if (stamp === pageFor) return;
    pageFor = stamp;
    try {
      const page = await getCasePage(rec.case.id);
      if (gone()) return;
      pageModel = modelFromPage(page);
      filmingAgain = false;
      paintCase();
    } catch {
      pageFor = "";
    }
  }

  function schedulePoll(): void {
    window.clearTimeout(pollTimer);
    if (pollWanted(rec, running, awaiting))
      pollTimer = window.setTimeout(() => void poll(), POLL_MS);
  }

  async function poll(): Promise<void> {
    if (gone()) return;
    try {
      rec = await getRecording(recordingId);
    } catch (err) {
      if (gone()) return;
      if (err instanceof ApiError && err.status === 404 && !saved) {
        teardown();
        host.innerHTML = goneHTML();
        return;
      }
      schedulePoll();
      return;
    }
    if (gone()) return;
    paintBar();
    void loadPage();
    paintCase();
    paintSave();
    schedulePoll();
  }

  function onLive(event: string, data: unknown): void {
    if (event === "take") {
      const state = (data as { state?: string } | null)?.state;
      if (state === "started") {
        awaiting = null;
        if (rec?.case.has_take) {
          filmingAgain = true;
          paintSave();
        }
      }
      if (state === "finished") {
        // The agent saves the take next and its tool waits on the replay while the turn runs. The
        // last step's label is over: the bar follows the replay, then the report.
        awaiting = rec?.replay?.batch_id ?? "";
        activity = "";
        window.setTimeout(() => void poll(), 1000);
      }
    }
    if (event === "activity") {
      const a = (data ?? {}) as { tool?: string; what?: string; state?: string };
      // Inside a take the step's own label (step_start) is the bar's text; the activity templates
      // ("Toca {what}") are for tools outside one, where `what` is a target and not a label.
      if (a.state !== "error" && !model.filming) {
        activity = activityText(a.tool ?? "", a.what ?? "");
        activityStep = null;
      }
      paintBar();
    }
    if (event === "step_start") {
      const d = (data ?? {}) as { label?: string; index?: number };
      if (d.label) {
        activity = d.label;
        activityStep = d.index ?? null;
      }
      paintBar();
    }
    // The entry the bar names landed (done, checked or failed): until the agent's next action the
    // bar says it works, instead of a finished check with a spinner.
    if (event === "step" || event === "check" || event === "step_failed") {
      const index = (data as { index?: number } | null)?.index;
      if (activityStep !== null && index === activityStep) {
        activity = "";
        activityStep = null;
        paintBar();
      }
    }
    model = reduce(model, event, data);
    paintCase();
    if (event === "take") paintBar();
  }

  function retryLive(): void {
    window.clearTimeout(retryTimer);
    if (gone() || !live) return;
    if (live.needsReopen() && running && !document.hidden) live.open();
    retryTimer = window.setTimeout(retryLive, LIVE_RETRY_MS);
  }

  function onChat(type: string, ev: ChatEvent | undefined): void {
    if (!ev || !chat || ev.chat_id !== chat.id) return;
    if (type === "turn_started") {
      running = true;
      paused = false;
      pausing = false;
      live?.setRunning(true);
      if (live?.needsReopen()) live.open();
    } else if (type === "turn_finished" || type === "turn_failed") {
      running = false;
      live?.setRunning(false);
      paintPoster();
      awaiting = null;
      activity = "";
      if (pausing) paused = true;
      pausing = false;
    } else if (type === "message_added" && ev.message?.role === "assistant") {
      void poll();
    }
    paintBar();
  }

  // True once the case is in the library and the done state is painted over the form.
  async function doSave(body: SaveBody): Promise<boolean> {
    try {
      const res = await saveRecording(recordingId, body);
      if (gone()) return true;
      saved = res;
      window.clearTimeout(pollTimer);
      // Nothing films a saved case: the live view keeps its last screen, or says it is over.
      live?.rest(t("tests.new.live.over"));
      // The agent can no longer save anything: a message would start a paid turn for nothing.
      conv?.setDisabled(true);
      for (const w of res.warnings ?? []) ctx.toast(w.message, "warn");
      paintSave();
      return true;
    } catch (err) {
      if (!gone()) ctx.toast(errorText(err), "err");
      return false;
    }
  }

  async function onBar(action: string): Promise<void> {
    if (!chat) return;
    try {
      if (action === "pause") {
        pausing = true;
        await pauseTurn(chat.id);
      } else if (action === "resume") {
        paused = false;
        paintBar();
        await resumeTurn(chat.id, t("tests.new.resume_text"));
      }
    } catch (err) {
      pausing = false;
      if (!gone()) ctx.toast(errorText(err), "err");
    }
  }

  function filmed(): boolean {
    return !!rec?.case.has_take || model.steps.length > 0 || model.checks.length > 0;
  }

  async function close(): Promise<void> {
    const back = () => ctx.go({ tab: "library" });
    if (saved || rec?.recording.status !== "open" || !filmed()) return back();
    const discard = await confirmDialog({
      title: t("tests.new.confirm.title"),
      message: t("tests.new.confirm.message"),
      confirmLabel: t("tests.new.confirm.discard"),
      cancelLabel: t("tests.new.confirm.later"),
      danger: true,
      action: () => discardRecording(recordingId),
    });
    if (gone()) return;
    if (discard) teardown();
    back();
  }

  function onClick(e: Event): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>(
      "[data-close],[data-bar],[data-save-again]",
    );
    if (!el) return;
    if (el.hasAttribute("data-close")) void close();
    else if (el.hasAttribute("data-save-again"))
      ctx.go({ view: "new", recordingId: "" }, { replace: true });
    else void onBar(el.dataset.bar ?? "");
  }

  function onVisible(): void {
    if (document.hidden || gone()) return;
    void poll();
    if (live?.needsReopen()) live.open();
  }

  function teardown(): void {
    if (gone()) return;
    destroyed = true;
    window.clearTimeout(pollTimer);
    window.clearTimeout(retryTimer);
    for (const off of offs) off();
    live?.destroy();
    conv?.destroy();
  }

  async function start(): Promise<void> {
    try {
      rec = await getRecording(recordingId);
      chat = await api.get<ChatInfo>(`/chats/${encodeURIComponent(rec.recording.chat_id)}`);
    } catch (err) {
      if (gone()) return;
      if (err instanceof ApiError && err.status === 404) {
        host.innerHTML = goneHTML();
        return;
      }
      host.innerHTML = emptyStateHTML({
        size: "block",
        tone: "danger",
        icon: "alert",
        title: t("tests.new.errors.load"),
        body: errorText(err),
        action: { label: t("tests.common.retry"), icon: "refresh", attrs: { "data-retry": "" } },
      });
      host.querySelector("[data-retry]")?.addEventListener("click", () => void start(), { signal });
      return;
    }
    if (gone()) return;
    host.innerHTML = shellHTML();
    host.querySelector('[data-tab="chat"]')?.classList.add("tnc-only-narrow");
    const list = $<HTMLElement>(".tnc-tabs");
    if (list) {
      tabs = bindTabs(list, {
        signal,
        onChange: (id) => showTab(id),
      });
    }
    if (narrow()) setTab("chat");
    running = chat.status === "running";
    const open = rec.recording.status === "open";
    conv = new ChatConversation(host.querySelector(".tnc-chat") as HTMLElement, {
      chat,
      agent: chat.agent_type,
      workspace: chat.workspace_id,
      commands: [],
      pickAgent: false,
      variant: "plain",
      sendMode: "steer",
      placeholder: t("tests.new.live.placeholder"),
    });
    void conv.load();
    // The person reads this chat here: what the agent says does not count as unread in the panel.
    offs.push(readingChat(chat.id));
    // A saved or discarded recording has no agent to talk to: the chat is read-only.
    if (!open) conv.setDisabled(true);
    live = new LiveView(host.querySelector("[data-vp]") as HTMLElement, chat.id, {
      onEvent: onLive,
    });
    live.setRunning(running);
    // A saved or discarded recording has no agent to open a browser: the stream would wait forever.
    if (open) live.open();
    else live.rest(t("tests.new.live.over"));
    offs.push(
      events.subscribe(CHAT_TOPIC, (f: Frame) => onChat(f.type, f.data as ChatEvent | undefined), {
        replay: false,
      }),
    );
    paintCtx();
    paintBar();
    paintCase();
    paintSave();
    void loadPage();
    schedulePoll();
    retryTimer = window.setTimeout(retryLive, LIVE_RETRY_MS);
    if (open && !running) void readPaused(chat.id);
  }

  // paused lives in memory: a recording left paused and reopened reads it from the chat.
  async function readPaused(chatId: string): Promise<void> {
    let last: unknown;
    try {
      last = await api.get<ChatMsg[]>(`/chats/${encodeURIComponent(chatId)}/messages?limit=1`);
    } catch {
      return;
    }
    if (gone() || running || !pausedFrom(last)) return;
    paused = true;
    paintBar();
  }

  host.addEventListener("click", onClick, { signal });
  document.addEventListener("visibilitychange", onVisible, { signal });
  window.addEventListener("resize", fitGrid, { signal });
  signal.addEventListener("abort", teardown, { once: true });
  void start();

  return {
    destroy: teardown,
    isDirty: () => false,
    refresh: () => void poll(),
  };
}

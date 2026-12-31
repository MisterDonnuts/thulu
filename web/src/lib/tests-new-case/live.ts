import { t } from "../../i18n";
import { ApiError, api } from "../api";
import { chatMd } from "../chat-markdown";
import {
  ChatConversation,
  type ChatEvent,
  type ChatInfo,
  type ChatMsg,
} from "../chat/conversation";
import { readingChat } from "../chat/reading";
import { CHAT_TOPIC, events, type Frame } from "../events";
import { listOf } from "../format";
import { getCasePage } from "../tests-api";
import { buttonHTML } from "../ui/button";
import { confirmDialog } from "../ui/confirm";
import { attrsHTML, type Attrs } from "../ui/dom";
import { textareaHTML } from "../ui/control";
import { emptyStateHTML } from "../ui/empty";
import { mascotButtonHTML, mascotLook, setMascotHelper, setMascotShut } from "../ui/mascot";
import { noteHTML } from "../ui/note";
import { pageHeadHTML } from "../ui/page-head";
import { panelHTML } from "../ui/panel";
import {
  runStepsHTML,
  runTrackHTML,
  runTrackStepHTML,
  type RunStepState,
  type RunTrackState,
} from "../ui/run-steps";
import { bindTabs, tabPanelAttrs, tabsHTML, type TabsHandle } from "../ui/tabs";
import { tagHTML } from "../ui/tag";
import { setTalkFilled, setTalkNow, talkBoxHTML } from "../ui/talk-box";
import type { Mounted, TestsCtx } from "../tests/context";
import { routeURL } from "../tests/router";
import { errorText, loadingHTML } from "../tests/view-state";
import {
  answerBrowser,
  artifactURL,
  discardRecording,
  getRecording,
  pauseTurn,
  pointBrowser,
  resumeTurn,
  saveRecording,
  switchExecutor,
  type PointedElement,
  type RecordingView,
  type SaveBody,
  type SaveResult,
} from "./api";
import {
  emptyModel,
  entriesOf,
  modelFromPage,
  reduce,
  type CaseModel,
  type Entry,
} from "./case-model";
import {
  executorIcon,
  executorName,
  isSame,
  loadExecutors,
  type Executor,
  type ExecutorChoices,
} from "./crew";
import { bindExecutor, crewHTML, paintKeepingFocus } from "./crew-picker";
import {
  driveText,
  emptyDrive,
  handOf,
  reduceDrive,
  tallyOf,
  tallyText,
  type Drive,
  type Hand,
} from "./drive-feed";
import { filmMark, filmText, reduceFilm, type Film } from "./film";
import { LiveView } from "./live-view";
import { SaveSection, savedHTML } from "./save";

const POLL_MS = 3000;
const LIVE_RETRY_MS = 5000;
const WHAT_MAX = 80;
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

export function activityText(tool: string, what: string): string {
  const key = ACTIVITY_KEYS[tool];
  return key ? t(key, { what: cut(what) }) : t("tests.new.activity.other");
}

export type BarState =
  | { kind: "replaying"; film: Film | null }
  | { kind: "testing"; film: Film }
  | { kind: "working"; text: string }
  | { kind: "reporting"; seconds: number }
  | { kind: "pausing" }
  | { kind: "paused" }
  | { kind: "passed"; seconds: number }
  | { kind: "failed"; reason: string }
  | { kind: "idle" };

export function barState(o: {
  rec: RecordingView | null;
  running: boolean;
  paused: boolean;
  pausing?: boolean;
  activity: string;
  awaiting: string | null;
  film?: Film | null;
}): BarState {
  const replay = o.rec?.replay;
  if (replay && (replay.status === "queued" || replay.status === "running"))
    return { kind: "replaying", film: o.film ?? null };
  const run = replay?.current ? replay.run : null;
  const seconds = Math.max(1, Math.round((run?.duration_ms ?? 0) / 1000));
  if (o.running) {
    if (o.pausing) return { kind: "pausing" };
    if (o.film && !o.film.ended) return { kind: "testing", film: o.film };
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

export function pollWanted(
  rec: RecordingView | null,
  running: boolean,
  awaiting: string | null,
): boolean {
  const s = rec?.replay?.status;
  if (s === "queued" || s === "running") return true;
  return running && awaiting !== null && (rec?.replay?.batch_id ?? "") === awaiting;
}

export function barText(s: BarState): string {
  switch (s.kind) {
    case "replaying":
      return s.film
        ? filmText(t("tests.new.bar.replaying"), s.film)
        : t("tests.new.bar.replay_starting");
    case "testing":
      return filmText(t("tests.new.bar.testing"), s.film);
    case "working":
      return s.text;
    case "pausing":
      return t("tests.new.bar.pausing");
    case "paused":
      return t("tests.new.bar.paused");
    case "reporting":
      return t("tests.new.bar.reporting", { s: s.seconds });
    case "passed":
      return t("tests.new.bar.passed_ask", { s: s.seconds });
    case "failed":
      return s.reason
        ? t("tests.new.bar.failed", { reason: s.reason })
        : t("tests.new.bar.failed_plain");
    case "idle":
      return t("tests.new.bar.idle");
  }
}

const isAlone = (s: BarState): boolean => s.kind === "replaying" || s.kind === "testing";

type Mark = "done" | "now" | "todo" | "ok" | "bad" | "skip";

export function markOf(e: Entry, i: number, entries: readonly Entry[], s: BarState): Mark {
  if (s.kind === "replaying" || s.kind === "testing") {
    const film = s.film;
    if (film && e.at.length) return filmMark(film, e.at[0]);
    const at = entries.findIndex((x) => x.kind === "step" && x.n === (film?.index ?? 0));
    if (at < 0 || i > at) return "todo";
    return i === at ? "now" : "ok";
  }
  if (e.bad) return "bad";
  if (e.notRun) return "skip";
  if (s.kind === "passed" || s.kind === "reporting") return "ok";
  return e.doing ? "now" : "done";
}

const entryName = (e: Entry): string =>
  e.kind === "check"
    ? t("tests.new.live.check", { label: e.label })
    : t("tests.new.live.step", { n: e.n, label: e.label });

const TRACK_STATE: Record<Mark, RunTrackState> = {
  done: "done",
  now: "doing",
  todo: "pending",
  skip: "pending",
  ok: "ok",
  bad: "bad",
};

export function trailHTML(entries: readonly Entry[], s: BarState, peek: string): string {
  return entries
    .map((e, i) =>
      e.dropped
        ? ""
        : runTrackStepHTML({
            label: e.label,
            name: entryName(e),
            state: TRACK_STATE[markOf(e, i, entries, s)],
            check: e.kind === "check",
            current: e.key === peek,
            attrs: { "data-entry": e.key },
          }),
    )
    .join("");
}

function stepState(e: Entry, mark: Mark): RunStepState {
  if (e.dropped) return "dropped";
  if (mark === "bad") return "bad";
  if (e.doing || mark === "now") return "doing";
  return mark === "todo" || mark === "skip" ? "pending" : "done";
}

export function scriptHTML(entries: readonly Entry[], s: BarState, peek: string): string {
  if (!entries.length)
    return emptyStateHTML({ size: "inline", title: t("tests.new.case.steps_empty") });
  return runStepsHTML(
    entries.map((e, i) => {
      const check = e.kind === "check";
      const mark = markOf(e, i, entries, s);
      return {
        label: e.label,
        lead: check || e.dropped ? undefined : String(e.n),
        leadIcon: check ? (mark === "bad" ? "x" : "check") : undefined,
        state: stepState(e, mark),
        current: e.key === peek,
        said: e.dropped ? t("tests.new.case.dropped") : e.doing ? "" : stateText(mark, check),
        attrs: { "data-entry": e.key },
      };
    }),
    { label: t("tests.new.live.script") },
  );
}

function stateText(mark: Mark, check: boolean): string {
  switch (mark) {
    case "bad":
      return check ? t("tests.new.case.check_bad") : t("tests.new.case.step_bad");
    case "todo":
      return t("tests.new.case.pending");
    case "skip":
      return t("tests.new.case.not_run");
    case "done":
    case "now":
    case "ok":
      return check ? t("tests.new.case.check_ok") : "";
  }
}

const iconButton = (icon: string, label: string, attrs: Attrs, cls?: string): string =>
  buttonHTML({ iconOnly: true, icon, label, variant: "ghost", size: "lg", cls, attrs });

function sidePanelHTML(): string {
  const script = {
    id: "script",
    label: t("tests.new.live.script"),
    tabId: "tnc-tab-script",
    panelId: "tnc-script",
  };
  const talk = {
    id: "talk",
    label: t("tests.new.live.talk"),
    tabId: "tnc-tab-talk",
    panelId: "tnc-talk",
  };
  return panelHTML({
    tag: "div",
    cls: "tnc-panel",
    bodyCls: "tnc-panel-body",
    id: "tnc-panel",
    attrs: { "data-panel": "", hidden: true },
    headHTML: tabsHTML({
      items: [script, talk],
      active: "script",
      variant: "pill",
      label: t("tests.new.live.script"),
      attrs: { "data-panel-tabs": "" },
    }),
    bodyHTML:
      `<section class="tnc-script"${attrsHTML(tabPanelAttrs(script, true))}>` +
      textareaHTML({
        look: "title",
        grow: true,
        attrs: {
          "data-name": "",
          rows: 1,
          maxlength: 300,
          "aria-label": t("tests.new.case.title"),
        },
      }) +
      `<div data-script></div>${noteHTML({ attrs: { "data-tally": "", hidden: true } })}</section>` +
      `<section class="tnc-talk"${attrsHTML(tabPanelAttrs(talk, false))}></section>`,
  });
}

function talkHTML(): string {
  return talkBoxHTML({
    cls: "tnc-bar",
    attrs: { "data-form": "" },
    parts: [
      { attrs: { "data-said": "", hidden: true } },
      { attrs: { "data-save": "", hidden: true } },
    ],
    rowAttrs: { "data-row": "" },
    leadHTML:
      mascotButtonHTML({
        label: t("tests.crew.change"),
        attrs: { "data-duo": "", "aria-haspopup": "dialog", "aria-expanded": "false" },
      }) + `<span class="tnc-ref" data-ref hidden></span>`,
    field: { id: "tnc-say", label: t("tests.new.bar.ask"), attrs: { "data-say": "" } },
    trailHTML:
      `<div class="tnc-acts" data-acts hidden></div>` +
      iconButton("target", t("tests.new.bar.point"), {
        "data-point": "",
        "aria-pressed": "false",
      }) +
      `<span data-hold hidden></span>`,
    send: { label: t("tests.new.bar.send"), hidden: true, attrs: { "data-send": "" } },
    floatHTML: panelHTML({
      tag: "div",
      raised: true,
      cls: "tnc-crew",
      attrs: {
        "data-crew": "",
        role: "dialog",
        "aria-label": t("tests.crew.change"),
        hidden: true,
      },
    }),
  });
}

function shellHTML(): string {
  return (
    `<div class="tnc-rec">` +
    pageHeadHTML({
      bar: true,
      flush: true,
      title: "",
      titleAttrs: { "data-title": "" },
      back: { label: t("tests.new.live.back"), attrs: { "data-close": "" } },
      statusHTML: noteHTML({ tag: "span", cls: "tnc-ctx", attrs: { "data-ctx": "" } }),
      actionsHTML: buttonHTML({
        label: t("tests.new.live.script"),
        icon: "list",
        variant: "ghost",
        attrs: { "data-toggle": "", "aria-expanded": "false", "aria-controls": "tnc-panel" },
      }),
    }) +
    `<div class="tnc-body"><div class="tnc-main">` +
    `<div class="tnc-work"><div class="tnc-vp" data-vp></div>` +
    runTrackHTML([], {
      label: t("tests.new.live.trail"),
      cls: "tnc-trail",
      attrs: { "data-trail": "" },
    }) +
    `</div>${talkHTML()}</div>${sidePanelHTML()}</div></div>`
  );
}

const roomy = (): boolean => window.matchMedia("(min-width: 1180px)").matches;

const px = (v: string): number => parseFloat(v) || 0;

function spaceBelow(el: HTMLElement): number {
  let sum = 0;
  for (let n: HTMLElement | null = el; n && n !== document.documentElement; n = n.parentElement) {
    const cs = getComputedStyle(n);
    sum += px(cs.marginBottom);
    if (n !== el) sum += px(cs.paddingBottom) + px(cs.borderBottomWidth);
  }
  return sum;
}

export function fitHeight(viewport: number, top: number, below: number): number {
  return Math.floor(viewport - top - Math.max(FIT_GAP_PX, below));
}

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
  let goesOn = false;
  let heldToPoint = false;
  let activity = "";
  let activityStep: number | null = null;
  let drive: Drive = emptyDrive();
  const hands = new Map<number, Hand>();
  const pictures = new Map<string, string>();
  let awaiting: string | null = null;
  let film: Film | null = null;
  let following = false;
  let saved: SaveResult | null = null;
  let said = "";
  let name: string | null = null;
  let peek = "";
  let pointing = false;
  let ref: PointedElement | null = null;
  let choices: ExecutorChoices | null = null;
  let switching = false;
  let pollTimer = 0;
  let retryTimer = 0;
  let destroyed = false;
  const gone = (): boolean => destroyed;
  const braking = (): boolean => pausing;
  let sawSave = false;
  const offs: Array<() => void> = [];

  const $ = <T extends HTMLElement>(sel: string) => host.querySelector<T>(sel);

  const isOpen = (): boolean => !saved && rec?.recording.status === "open";
  const canAct = (): boolean => isOpen() && ctx.canWrite && ctx.isPerson;
  const executor = (): Executor => rec?.recording.executor ?? {};
  const tester = (): string => [rec?.recording.tester, chat?.agent_type].find(Boolean) ?? "";
  const state = (): BarState =>
    barState({
      rec,
      running,
      paused,
      pausing,
      activity: activity || driveText(drive, tester()),
      awaiting,
      film,
    });
  const shown = (): CaseModel => (pageModel && !filmingAgain ? pageModel : model);
  const entries = (): Entry[] => entriesOf(shown());
  const title = (): string => name ?? [shown().title, rec?.case.title].find(Boolean) ?? "";

  function fit(): void {
    const el = $(".tnc-rec");
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY;
    const h = fitHeight(window.innerHeight, top, spaceBelow(el));
    if (h > 0) el.style.setProperty("--tnc-fit", `${h}px`);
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

  function paintTop(): void {
    const h1 = $("[data-title]");
    if (h1) h1.textContent = title() || cut(rec?.recording.what ?? "") || t("tests.new.title");
    const el = $("[data-ctx]");
    if (!el || !rec) return;
    const env = rec.recording.environment?.label ?? "";
    const account = rec.recording.account_label || t("tests.new.prescreen.no_account");
    el.textContent = env ? t("tests.new.live.context", { env, account }) : account;
  }

  function paintName(): void {
    const area = $<HTMLTextAreaElement>("[data-name]");
    if (!area) return;
    if (document.activeElement !== area && area.value !== title()) area.value = title();
    area.placeholder = cut(rec?.recording.what ?? "");
    area.readOnly = !canAct();
  }

  function paintScript(): void {
    const s = state();
    const list = entries();
    if (peek && !list.some((e) => e.key === peek)) leavePeek();
    const trail = $("[data-trail]");
    if (trail) paintKeepingEntry(trail, trailHTML(list, s, peek));
    const ol = $("[data-script]");
    if (ol) paintKeepingEntry(ol, scriptHTML(list, s, peek));
    const tally = $("[data-tally]");
    if (tally) {
      const seen = model.steps.filter((x) => !x.dropped).map((x) => x.index);
      const text = isSame(executor()) ? "" : tallyText(tallyOf(seen, hands), listOf);
      tally.textContent = text;
      tally.hidden = !text || running;
    }
    paintName();
    paintTop();
  }

  function paintKeepingEntry(root: HTMLElement, html: string): void {
    if (root.dataset.html === html) return;
    const el = document.activeElement as HTMLElement | null;
    const key = el && root.contains(el) ? el.dataset.entry : undefined;
    root.dataset.html = html;
    root.innerHTML = html;
    if (key) root.querySelector<HTMLElement>(`[data-entry="${CSS.escape(key)}"]`)?.focus();
  }

  function actsHTML(): string {
    if (!canAct()) return peek ? backButton() : "";
    if (peek)
      return (
        buttonHTML({ label: t("tests.new.bar.drop"), attrs: { "data-edit": "drop" } }) +
        buttonHTML({ label: t("tests.new.bar.redo"), attrs: { "data-edit": "redo" } }) +
        backButton()
      );
    const picks = drive.doubt?.choices ?? [];
    if (picks.length < 2) return "";
    return picks
      .map((c, i) =>
        buttonHTML({
          label: `${i + 1} ${cutName(c.name)}`,
          title: c.name,
          attrs: { "data-pick": c.id },
        }),
      )
      .join("");
  }

  const cutName = (s: string): string => (s.length > 22 ? `${s.slice(0, 21)}…` : s);
  const backButton = (): string =>
    buttonHTML({
      label: t("tests.new.bar.back"),
      variant: "primary",
      attrs: { "data-unpeek": "" },
    });

  function handText(s: BarState): string {
    if (peek) return "";
    if (pointing) return heldToPoint ? t("tests.new.bar.pointing_hint") : "";
    if (isAlone(s)) return t("tests.new.bar.alone");
    if (s.kind === "pausing")
      return goesOn ? t("tests.new.bar.pausing_sent") : t("tests.new.bar.pausing_hint");
    if (s.kind === "paused") return t("tests.new.bar.paused_hint");
    if (!running) return "";
    if ((drive.doubt?.choices.length ?? 0) > 1)
      return t("tests.new.drive.choose_else", { tester: tester() });
    const busy = drive.state === "working" && !drive.answered;
    return busy && !isSame(executor())
      ? t("tests.new.bar.clicks", { executor: executorName(executor(), choices) })
      : tester();
  }

  function sentence(s: BarState): string {
    if (pointing) return t("tests.new.bar.pointing");
    const at = peek ? entries().find((e) => e.key === peek) : null;
    return at ? at.label : barText(s);
  }

  function placeholder(): string {
    if (ref) return t("tests.new.bar.ask_ref");
    return drive.doubt ? t("tests.new.bar.ask_doubt") : t("tests.new.bar.ask");
  }

  const stoppable = (s: BarState): boolean =>
    running && s.kind !== "reporting" && s.kind !== "replaying";

  function paintBar(): void {
    const root = $(".tnc-rec");
    const input = $<HTMLInputElement>("[data-say]");
    if (!root || !input) return;
    const s = state();
    const alone = isAlone(s);
    const has = input.value.trim() !== "";
    const two = !isSame(executor());
    const busy = s.kind === "working" || s.kind === "reporting";
    const clicks = two && s.kind === "working" && drive.state === "working" && !drive.answered;
    live?.setHand(
      s.kind === "failed"
        ? "bad"
        : s.kind === "pausing" || s.kind === "paused"
          ? s.kind
          : busy
            ? "agent"
            : "none",
    );
    setMascotShut(root, alone);
    setMascotHelper(
      root,
      two ? executorIcon(executor()) : "",
      alone ? "away" : clicks ? "working" : "idle",
    );
    setTalkNow(root, { who: handText(s), line: sentence(s) });
    input.placeholder = placeholder();
    input.disabled = !canAct();
    setTalkFilled(root, has || ref !== null);
    const chip = $("[data-ref]");
    if (chip) {
      const label = ref ? [refName(ref), ref.within].filter(Boolean).join(" · ") : "";
      if (chip.dataset.label !== label) {
        chip.dataset.label = label;
        chip.innerHTML = label ? refHTML(label) : "";
      }
      chip.hidden = !ref;
    }
    const acts = $("[data-acts]");
    if (acts) {
      const html = actsHTML();
      if (acts.dataset.html !== html) {
        acts.dataset.html = html;
        acts.innerHTML = html;
      }
      acts.hidden = !html || has || ref !== null;
    }
    const send = $("[data-send]");
    if (send) send.hidden = !has;
    const hold = $("[data-hold]");
    if (hold) {
      const action =
        has || peek || !canAct()
          ? ""
          : s.kind === "pausing"
            ? "pausing"
            : paused
              ? "resume"
              : stoppable(s)
                ? "pause"
                : "";
      if (hold.dataset.action !== action) {
        const focused = hold.contains(document.activeElement);
        hold.dataset.action = action;
        hold.innerHTML = holdHTML(action);
        hold.hidden = !action;
        if (focused) hold.querySelector<HTMLElement>("button")?.focus();
      }
    }
    const point = $<HTMLButtonElement>("[data-point]");
    if (point) {
      point.hidden = !canAct() || alone || peek !== "" || !live?.watching();
      point.setAttribute("aria-pressed", String(pointing));
    }
    const duo = $<HTMLButtonElement>("[data-duo]");
    if (duo) duo.disabled = !canAct();
    paintSaid(s);
  }

  const refName = (el: PointedElement): string => el.name || el.role || t("tests.new.point.at");

  function paintSaid(s: BarState): void {
    const el = $("[data-said]");
    if (!el) return;
    const waits = !running && isOpen() && (s.kind === "idle" || s.kind === "failed");
    const html =
      waits && said
        ? `<div class="tnc-said md">${chatMd(said)}</div>${buttonHTML({ label: t("tests.new.bar.read_all"), variant: "link", attrs: { "data-read-all": "" } })}`
        : "";
    if (el.dataset.html !== html) {
      el.dataset.html = html;
      el.innerHTML = html;
    }
    el.hidden = !html;
  }

  function paintSave(): void {
    const el = $<HTMLElement>("[data-save]");
    const row = $("[data-row]");
    if (!el || !rec || !row) return;
    const done = saved !== null || rec.recording.status === "saved" || rec.case.state === "library";
    row.hidden = done;
    if (done) {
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
      if (roomy()) openPanel("script");
    }
  }

  function paintFilm(): void {
    const run = rec?.replay?.run;
    if (!live || running) {
      live?.offerVideo("");
      return;
    }
    if (run?.poster_id) live.showPoster(artifactURL(run.poster_id));
    const watch = run?.video_id && state().kind !== "replaying" && !peek && !pointing;
    live.offerVideo(watch ? artifactURL(run.video_id) : "");
  }

  function paintAll(): void {
    paintBar();
    paintScript();
    paintSave();
    paintFilm();
  }

  function openPanel(which: "script" | "talk" | ""): void {
    const panel = $("[data-panel]");
    if (!panel) return;
    panel.hidden = !which;
    $("[data-toggle]")?.setAttribute("aria-expanded", String(which !== ""));
    if (!which) return;
    tabs?.select(which);
    if (which === "talk") conv?.revealed();
  }

  function look(key: string): void {
    const e = entries().find((x) => x.key === key);
    if (!e || e.doing) return;
    if (peek === key) {
      leavePeek();
      paintAll();
      return;
    }
    const seen = shown() === model ? (pictures.get(key) ?? "") : "";
    const src = e.shot ? artifactURL(e.shot) : seen;
    peek = key;
    setPointing(false);
    heldToPoint = false;
    live?.offerVideo("");
    live?.peek(src);
    paintAll();
  }

  function leavePeek(): void {
    peek = "";
    live?.peek("");
  }

  async function say(text: string): Promise<void> {
    if (!conv || !canAct()) return;
    paused = false;
    heldToPoint = false;
    goesOn = pausing;
    said = "";
    const sent = await conv.sendText(text);
    if (!sent && !gone()) ctx.toast(t("tests.new.errors.load"), "err");
    paintAll();
  }

  async function answer(a: { pick?: string; hint?: string }): Promise<boolean> {
    if (!chat) return false;
    try {
      await answerBrowser(chat.id, a);
      return true;
    } catch (err) {
      if (gone()) return true;
      if (!(err instanceof ApiError && err.status === 409)) ctx.toast(errorText(err), "err");
      else if (a.pick) ctx.toast(t("tests.new.drive.late"));
      return false;
    }
  }

  async function submit(): Promise<void> {
    const input = $<HTMLInputElement>("[data-say]");
    const text = input?.value.trim() ?? "";
    if (!input || !text) return;
    const about = ref;
    const doubt = drive.doubt?.kind === "help" ? drive.doubt : null;
    input.value = "";
    input.blur();
    setRef(null);
    paintBar();
    if (doubt && !about) {
      const pick = /^\d$/.test(text) ? doubt.choices.at(Number(text) - 1) : undefined;
      if (await answer(pick && text !== "0" ? { pick: pick.id } : { hint: text })) return;
    }
    if (!about) return say(text);
    const { within } = about;
    await say(
      within
        ? t("tests.new.point.message_within", { name: refName(about), within, text })
        : t("tests.new.point.message", { name: refName(about), text }),
    );
  }

  function setPointing(on: boolean): void {
    pointing = on;
    live?.setPointing(on);
    if (on) setRef(null);
  }

  function setRef(el: PointedElement | null): void {
    ref = el;
    live?.ring(el?.box ?? null);
  }

  function startPointing(): void {
    const s = state();
    setPointing(true);
    if (!paused && !pausing && stoppable(s)) {
      heldToPoint = true;
      void hold("pause");
    }
    paintAll();
  }

  function letGo(): void {
    setPointing(false);
    setRef(null);
    const resume =
      heldToPoint && (paused || pausing) && !$<HTMLInputElement>("[data-say]")?.value.trim();
    heldToPoint = false;
    if (resume) void hold("resume");
    paintAll();
  }

  async function pointed(at: { x: number; y: number }): Promise<void> {
    if (!chat) return;
    try {
      const { element } = await pointBrowser(chat.id, at);
      if (gone()) return;
      if (!pointing) return;
      if (!element) {
        ctx.toast(t("tests.new.point.nothing"));
        return;
      }
      setPointing(false);
      setRef(element);
      paintBar();
      $<HTMLInputElement>("[data-say]")?.focus();
    } catch (err) {
      if (!gone()) ctx.toast(errorText(err), "err");
    }
  }

  async function edit(what: string): Promise<void> {
    const e = entries().find((x) => x.key === peek);
    leavePeek();
    paintAll();
    if (!e) return;
    await say(
      what === "drop"
        ? t("tests.new.edit.drop", { label: e.label })
        : t("tests.new.edit.redo", { label: e.label }),
    );
  }

  function paintCrew(): void {
    const panel = $("[data-crew]:not([hidden]) > .panel-body");
    if (panel)
      paintKeepingFocus(panel, crewHTML({ agent: tester(), executor: executor() }, null, choices));
  }

  function toggleCrew(on: boolean): void {
    const panel = $("[data-crew]");
    if (!panel) return;
    panel.hidden = !on;
    $("[data-duo]")?.setAttribute("aria-expanded", String(on));
    if (!on) return;
    paintCrew();
    panel.querySelector<HTMLElement>("input:checked")?.focus();
    void loadExecutors(tester()).then(
      (c) => {
        if (gone()) return;
        choices = c;
        paintCrew();
      },
      (err: unknown) => {
        if (!gone()) ctx.toast(errorText(err), "err");
      },
    );
  }

  async function changeExecutor(e: Executor): Promise<void> {
    if (!rec || switching) return;
    const before = rec.recording.executor;
    switching = true;
    rec.recording.executor = e;
    paintCrew();
    paintBar();
    try {
      await switchExecutor(recordingId, e);
    } catch (err) {
      if (gone()) return;
      rec.recording.executor = before;
      ctx.toast(errorText(err), "err");
    } finally {
      switching = false;
    }
    paintCrew();
    paintBar();
  }

  async function loadPage(): Promise<void> {
    if (!rec?.case.has_take) return;
    const stamp = `${rec.case.id}|${rec.case.take_updated_at ?? ""}|${rec.replay?.run?.id ?? ""}|${rec.replay?.status ?? ""}`;
    if (stamp === pageFor) return;
    pageFor = stamp;
    try {
      const page = await getCasePage(rec.case.id);
      if (gone()) return;
      pageModel = modelFromPage(page);
      filmingAgain = false;
      paintAll();
    } catch {
      pageFor = "";
    }
  }

  function schedulePoll(): void {
    window.clearTimeout(pollTimer);
    if (pollWanted(rec, running, awaiting))
      pollTimer = window.setTimeout(() => void poll(), POLL_MS);
  }

  function followReplay(): void {
    const r = saved ? null : rec?.replay;
    const on = r?.status === "queued" || r?.status === "running";
    if (r && on) live?.openReplay(r.batch_id);
    else if (following) {
      live?.closeReplay();
      film = null;
    }
    following = on;
  }

  async function poll(): Promise<void> {
    if (gone()) return;
    try {
      const next = await getRecording(recordingId);
      if (switching && rec) next.recording.executor = rec.recording.executor;
      rec = next;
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
    followReplay();
    void loadPage();
    paintAll();
    schedulePoll();
  }

  function onDrive(data: unknown): void {
    drive = reduceDrive(drive, data);
    live?.drawChoices(drive.doubt?.choices.length && canAct() ? drive.doubt.choices : []);
    paintBar();
  }

  function onTake(data: unknown): void {
    const st = (data as { state?: string } | null)?.state;
    if (st === "started") {
      awaiting = null;
      hands.clear();
      pictures.clear();
      leavePeek();
      if (rec?.case.has_take) {
        filmingAgain = true;
        paintSave();
      }
    }
    if (st === "finished") {
      awaiting = rec?.replay?.batch_id ?? "";
      activity = "";
      window.setTimeout(() => void poll(), 1000);
    }
  }

  function onActivity(data: unknown): void {
    const a = (data ?? {}) as { tool?: string; what?: string; state?: string };
    if (a.state === "error" || model.filming) return;
    activity = activityText(a.tool ?? "", a.what ?? "");
    activityStep = null;
  }

  function onLanded(event: string, data: unknown): void {
    const index = (data as { index?: number } | null)?.index;
    if (index === undefined) return;
    if (activityStep === index) {
      activity = "";
      activityStep = null;
    }
    if (event === "step_failed") return;
    const shot = live?.picture() ?? "";
    if (shot) pictures.set(`${event === "check" ? "c" : "s"}${index}`, shot);
    if (event !== "step") return;
    hands.set(index, handOf(drive));
    if (drive.answered) drive = { ...drive, answered: null };
  }

  function onLive(event: string, data: unknown): void {
    if (event === "drive") {
      onDrive(data);
      return;
    }
    if (event === "film" || event === "film_step") {
      film = reduceFilm(film, event, data);
      paintBar();
      paintScript();
      return;
    }
    if (event === "take") onTake(data);
    if (event === "activity") onActivity(data);
    if (event === "step_start") {
      const d = (data ?? {}) as { label?: string; index?: number };
      if (d.label) {
        activity = d.label;
        activityStep = d.index ?? null;
      }
    }
    if (event === "step" || event === "check" || event === "step_failed") onLanded(event, data);
    model = reduce(model, event, data);
    paintBar();
    paintScript();
  }

  function retryLive(): void {
    window.clearTimeout(retryTimer);
    if (gone() || !live) return;
    if (live.needsReopen() && (running || paused) && !document.hidden) live.open();
    retryTimer = window.setTimeout(retryLive, LIVE_RETRY_MS);
  }

  function onChat(type: string, ev: ChatEvent | undefined): void {
    if (!ev || !chat || ev.chat_id !== chat.id) return;
    if (type === "turn_started") {
      running = true;
      paused = false;
      pausing = false;
      goesOn = false;
      said = "";
      drive = emptyDrive();
      live?.setRunning(true);
      if (live?.needsReopen()) live.open();
    } else if (type === "turn_finished" || type === "turn_failed") {
      running = false;
      live?.setRunning(false);
      live?.drawChoices([]);
      drive = emptyDrive();
      awaiting = null;
      activity = "";
      if (pausing) paused = type === "turn_failed" && !goesOn;
      pausing = false;
      goesOn = false;
    } else if (type === "message_added" && ev.message?.role === "assistant") {
      said = ev.message.text;
      void poll();
    }
    paintAll();
  }

  async function doSave(body: SaveBody): Promise<boolean> {
    const own = name?.trim();
    try {
      const res = await saveRecording(recordingId, own ? { ...body, title: own } : body);
      if (gone()) return true;
      saved = res;
      window.clearTimeout(pollTimer);
      live?.rest(t("tests.new.live.over"));
      conv?.setDisabled(true);
      setPointing(false);
      leavePeek();
      for (const w of res.warnings ?? []) ctx.toast(w.message, "warn");
      paintAll();
      return true;
    } catch (err) {
      if (!gone()) ctx.toast(errorText(err), "err");
      return false;
    }
  }

  async function hold(action: string): Promise<void> {
    if (!chat || (pausing && action === "pause")) return;
    try {
      if (action === "pause") {
        pausing = true;
        live?.drawChoices([]);
        paintBar();
        const res = await pauseTurn(chat.id);
        if (res?.canceled === false && braking()) {
          pausing = false;
          running = false;
          live?.setRunning(false);
          paintAll();
        }
      } else if (action === "resume") {
        paused = false;
        heldToPoint = false;
        goesOn = pausing;
        setPointing(false);
        setRef(null);
        paintBar();
        await resumeTurn(chat.id, t("tests.new.resume_text"));
      }
    } catch (err) {
      if (action === "resume") paused = !pausing;
      else pausing = false;
      goesOn = false;
      heldToPoint = false;
      paintBar();
      if (!gone()) ctx.toast(errorText(err), "err");
    }
  }

  function filmed(): boolean {
    return !!rec?.case.has_take || model.steps.length > 0 || model.checks.length > 0;
  }

  async function close(): Promise<void> {
    const back = () => ctx.go({ tab: "library" });
    if (!isOpen() || !filmed()) return back();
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

  const CLICKS: Array<[string, (el: HTMLElement) => void]> = [
    ["[data-close]", () => void close()],
    ["[data-save-again]", () => ctx.go({ view: "new", recordingId: "" }, { replace: true })],
    ["[data-toggle]", () => openPanel($("[data-panel]")?.hidden ? "script" : "")],
    ["[data-read-all]", () => openPanel("talk")],
    ["[data-bar]", (el) => void hold(el.dataset.bar ?? "")],
    ["[data-entry]", (el) => look(el.dataset.entry ?? "")],
    ["[data-edit]", (el) => void edit(el.dataset.edit ?? "")],
    [
      "[data-unpeek]",
      () => {
        leavePeek();
        paintAll();
      },
    ],
    ["[data-acts] [data-pick]", (el) => void answer({ pick: el.dataset.pick })],
    [
      "[data-point]",
      () => {
        if (pointing) letGo();
        else startPointing();
      },
    ],
    ["[data-unref]", () => letGo()],
    ["[data-duo]", () => toggleCrew($("[data-crew]")?.hidden ?? false)],
  ];

  function onClick(e: Event): void {
    const target = e.target as HTMLElement;
    if (!target.closest("[data-duo],[data-crew]") && target.isConnected) toggleCrew(false);
    for (const [sel, run] of CLICKS) {
      const el = target.closest<HTMLElement>(sel);
      if (el) {
        run(el);
        return;
      }
    }
  }

  function onKey(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    if (e.key === "Escape") onEscape(e);
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable;
    if (typing || e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
    const pick = canAct() ? drive.doubt?.choices.at(Number(e.key) - 1) : undefined;
    if (pick) void answer({ pick: pick.id });
  }

  function onEscape(e: KeyboardEvent): void {
    if ($("[data-crew]")?.hidden === false) {
      e.stopPropagation();
      toggleCrew(false);
      $("[data-duo]")?.focus();
      return;
    }
    if (!pointing && !ref && !peek) return;
    e.stopPropagation();
    leavePeek();
    letGo();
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

  function loadFailed(err: unknown): void {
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
  }

  async function start(): Promise<void> {
    try {
      rec = await getRecording(recordingId);
      chat = await api.get<ChatInfo>(`/chats/${encodeURIComponent(rec.recording.chat_id)}`);
    } catch (err) {
      if (!gone()) loadFailed(err);
      return;
    }
    if (gone()) return;
    host.innerHTML = shellHTML();
    const list = $("[data-panel-tabs]");
    if (list)
      tabs = bindTabs(list, {
        onChange: (id) => {
          if (id === "talk") conv?.revealed();
        },
        signal,
      });
    running = chat.status === "running";
    const open = rec.recording.status === "open";
    conv = new ChatConversation(host.querySelector("#tnc-talk") as HTMLElement, {
      chat,
      agent: chat.agent_type,
      workspace: chat.workspace_id,
      commands: [],
      pickAgent: false,
      variant: "plain",
      sendMode: "steer",
      placeholder: t("tests.new.bar.ask"),
    });
    void conv.load();
    offs.push(readingChat(chat.id));
    if (!open) conv.setDisabled(true);
    live = new LiveView(host.querySelector("[data-vp]") as HTMLElement, chat.id, {
      onEvent: onLive,
      onPoint: (at) => void pointed(at),
      onPick: (id) => void answer({ pick: id }),
      onAim: (x, y) => mascotLook(host, x, y),
    });
    live.setRunning(running);
    if (open) live.open();
    else live.rest(t("tests.new.live.over"));
    const crew = $("[data-crew]");
    if (crew)
      bindExecutor(
        crew,
        { executor, choices: () => choices, pick: (e) => void changeExecutor(e) },
        signal,
      );
    offs.push(
      events.subscribe(CHAT_TOPIC, (f: Frame) => onChat(f.type, f.data as ChatEvent | undefined), {
        replay: false,
      }),
    );
    followReplay();
    fit();
    paintAll();
    void loadPage();
    schedulePoll();
    retryTimer = window.setTimeout(retryLive, LIVE_RETRY_MS);
    if (open && !running) void readLast(chat.id);
  }

  async function readLast(chatId: string): Promise<void> {
    let last: unknown;
    try {
      last = await api.get<ChatMsg[]>(`/chats/${encodeURIComponent(chatId)}/messages?limit=1`);
    } catch {
      return;
    }
    if (gone() || running) return;
    paused = pausedFrom(last);
    const m = Array.isArray(last) ? (last.at(-1) as ChatMsg | undefined) : undefined;
    if (m?.role === "assistant" && !paused) said = m.text;
    paintBar();
  }

  host.addEventListener("click", onClick, { signal });
  host.addEventListener(
    "submit",
    (e) => {
      e.preventDefault();
      void submit();
    },
    { signal },
  );
  host.addEventListener(
    "input",
    (e) => {
      const el = e.target as HTMLElement;
      if (el.matches("[data-name]")) {
        name = (el as HTMLTextAreaElement).value;
        paintTop();
      } else if (el.matches("[data-say]")) paintBar();
    },
    { signal },
  );
  document.addEventListener("keydown", onKey, { signal });
  document.addEventListener("visibilitychange", onVisible, { signal });
  window.addEventListener("resize", fit, { signal });
  signal.addEventListener("abort", teardown, { once: true });
  void start();

  return {
    destroy: teardown,
    isDirty: () => false,
    refresh: () => void poll(),
  };
}

const refHTML = (label: string): string =>
  tagHTML(label, {
    size: "lg",
    color: "blue",
    title: label,
    removable: { label: t("tests.new.bar.unpoint"), attrs: { "data-unref": "" } },
  });

function holdHTML(action: string): string {
  if (action === "pause")
    return iconButton("pause", t("tests.new.bar.pause"), { "data-bar": "pause" });
  if (action === "pausing")
    return iconButton(
      "refresh",
      t("tests.new.bar.pausing"),
      { "aria-disabled": "true", "aria-busy": "true" },
      "is-busy",
    );
  if (action === "resume")
    return buttonHTML({
      label: t("tests.new.bar.resume"),
      icon: "play",
      variant: "primary",
      attrs: { "data-bar": "resume" },
    });
  return "";
}

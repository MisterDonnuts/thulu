import { SLOT, t, tParts } from "../i18n";
import {
  authorLabel,
  classifyEvent,
  type RunInfo,
  type StreamEvent,
  type SystemEntry,
  type Viewer,
} from "./activity";
import {
  excerpt,
  runNoticesHTML,
  runPillHTML,
  systemTextHTML,
  type ActivityCtx,
} from "./activity-html";
import { cmAvatarHTML, commentKind, decisionLabel, type KindedComment } from "./comments";
import { spanText } from "./journey";
import type { VerdictMark, Visit } from "./rounds";
import { refsText } from "./needs-you";
import { fmtClock, fmtDayClock, fmtDate } from "./time";
import {
  badgeHTML,
  buttonHTML,
  checkHTML,
  commentHTML,
  commentNoteHTML,
  disclosureHTML,
  emptyStateHTML,
  esc,
  glyphHTML,
  groupHeadHTML,
  noteHTML,
  rowGroupBoxedHTML,
  sectionHeadHTML,
  selectHTML,
  statGroupHTML,
  statTileHTML,
  type GlyphTone,
  type SelectOption,
} from "./ui";

export const ROUND_STEP = 3;

export type EndKind =
  | "passed"
  | "agent_back"
  | "person_back"
  | "person_moved"
  | "stopped_moved"
  | "stopped_back"
  | "running"
  | "waiting"
  | "idle";

export interface VisitEnd {
  kind: EndKind;
  to: string;
  who: string;
  whoSource: string;
  commentID: string;
}

export type ItemKind =
  "run" | "question" | "stop" | "decision" | "relaunch" | "access" | "comment" | "system";

export interface ActivityItem {
  kind: ItemKind;
  at: string;
  run?: RunInfo;
  note?: KindedComment;
  comment?: KindedComment;
  reply?: KindedComment;
  event?: StreamEvent;
}

export interface VisitCard {
  key: string;
  visit: Visit;
  end: VisitEnd;
  items: ActivityItem[];
  runs: RunInfo[];
  questions: number;
  stops: number;
  failed: number;
}

export interface RoundCard {
  n: number;
  at: string;
  opener: Visit;
  openedBy: { who: string; whoSource: string; back: boolean; from: string; reason: string };
  visits: VisitCard[];
}

export interface RoundsInput {
  visits: readonly Visit[];
  runs: readonly RunInfo[];
  comments: readonly KindedComment[];
  events: readonly StreamEvent[];
  running: boolean;
  waiting: boolean;
  questionComments?: ReadonlySet<string>;
}

export function visitKey(v: Pick<Visit, "round">, index: number): string {
  return `${v.round}:${index}`;
}

export function inVisit(v: Pick<Visit, "at" | "until">, at: string): boolean {
  return !!at && at >= v.at && (!v.until || at < v.until);
}

const FAILED = new Set(["failed", "not_started", "out_of_turns"]);

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function referencedComments(input: RoundsInput): Set<string> {
  const ids = new Set<string>();
  for (const v of input.visits) {
    if (v.commentID) ids.add(v.commentID);
    if (v.next?.commentID) ids.add(v.next.commentID);
  }
  for (const e of input.events) {
    const id = str(e.payload?.comment_id);
    if (id) ids.add(id);
  }
  return ids;
}

export function visitEnd(
  v: Visit,
  isLast: boolean,
  input: Pick<RoundsInput, "comments" | "running" | "waiting">,
  runs: readonly RunInfo[],
  stopped: boolean,
): VisitEnd {
  const none = { who: "", whoSource: "", commentID: "" };
  if (!v.next) {
    if (isLast && input.running) return { kind: "running", to: "", ...none };
    if (isLast && input.waiting) return { kind: "waiting", to: "", ...none };
    return { kind: "idle", to: "", ...none };
  }
  const n = v.next;
  const commentID = n.commentID ?? "";
  if (!n.byPerson) {
    if (!n.back) return { kind: "passed", to: n.stage, ...none };
    const agent = [runs.at(-1)?.agent, v.verdicts.at(-1)?.agent].find(Boolean) ?? "";
    return { kind: "agent_back", to: n.stage, who: agent, whoSource: "agent", commentID: "" };
  }
  const c = commentID ? input.comments.find((x) => x.id === commentID) : undefined;
  const who = c?.author ?? "";
  const whoSource = c?.source ?? "user";
  const kind: EndKind = n.back
    ? stopped
      ? "stopped_back"
      : "person_back"
    : stopped
      ? "stopped_moved"
      : "person_moved";
  return { kind, to: n.stage, who, whoSource, commentID };
}

function visitItems(
  v: Visit,
  input: RoundsInput,
  referenced: ReadonlySet<string>,
  system: boolean,
): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const r of input.runs) {
    if (inVisit(v, r.startedAt))
      items.push({ kind: "run", at: r.startedAt, run: r, note: runNote(r, input) });
  }
  const replies = (id: string) => input.comments.filter((c) => c.parent_id === id);
  for (const c of input.comments) {
    if (c.parent_id || !inVisit(v, c.created_at)) continue;
    const kind = commentKind(c, input.questionComments);
    if (kind === "question")
      items.push({ kind: "question", at: c.created_at, comment: c, reply: replies(c.id)[0] });
    else if (kind === "block") {
      const reply = replies(c.id).find((r) => commentKind(r) === "decision") ?? replies(c.id)[0];
      items.push({ kind: "stop", at: c.created_at, comment: c, reply });
    } else if (kind === "decision" && !referenced.has(c.id)) {
      items.push({ kind: "decision", at: c.created_at, comment: c });
    } else if (kind === "comment" && c.source === "user") {
      items.push({ kind: "comment", at: c.created_at, comment: c });
    } else if (system && (c.source === "system" || kind === "pause")) {
      items.push({ kind: "system", at: c.created_at, comment: c });
    }
  }
  const stopped = items.filter((x) => x.kind === "stop").map((x) => Date.parse(x.at));
  for (const e of input.events) {
    if (!inVisit(v, e.created_at)) continue;
    if (e.kind === "task_blocked") {
      const at = Date.parse(e.created_at);
      if (!stopped.some((x) => Math.abs(x - at) <= NEAR_MS))
        items.push({ kind: "stop", at: e.created_at, event: e });
    } else if (e.kind === "relaunch_requested")
      items.push({ kind: "relaunch", at: e.created_at, event: e });
    else if (e.kind === "test_cases_access_given")
      items.push({ kind: "access", at: e.created_at, event: e });
    else if (system && e.kind !== "stage_entered" && classifyEvent(e.kind)) {
      items.push({ kind: "system", at: e.created_at, event: e });
    }
  }
  return items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

const NEAR_MS = 5 * 60 * 1000;

function runNote(r: RunInfo, input: RoundsInput): KindedComment | undefined {
  if (!r.agent || !r.startedAt) return undefined;
  const end = r.finishedAt ? Date.parse(r.finishedAt) + NEAR_MS : Infinity;
  return input.comments
    .filter((c) => {
      if (c.parent_id || c.author !== r.agent || c.source === "user") return false;
      if (c.created_at < r.startedAt || Date.parse(c.created_at) > end) return false;
      const kind = commentKind(c, input.questionComments);
      return kind !== "question" && kind !== "block";
    })
    .at(-1);
}

function backVerdict(v: Visit): VerdictMark | undefined {
  return [...v.verdicts].reverse().find((x) => x.kickBackTo) ?? v.verdicts.at(-1);
}

export function verdictText(v: Pick<VerdictMark, "reason" | "headline"> | undefined): string {
  const reason = (v?.reason ?? "").trim();
  const headline = (v?.headline ?? "").trim();
  return /\s/.test(reason) ? reason : headline || reason;
}

export function buildRounds(input: RoundsInput, opts: { system: boolean }): RoundCard[] {
  const referenced = referencedComments(input);
  const cards = new Map<number, RoundCard>();
  input.visits.forEach((v, i) => {
    const items = visitItems(v, input, referenced, opts.system);
    const runs = items.flatMap((x) => (x.kind === "run" && x.run ? [x.run] : []));
    const stops = items.filter((x) => x.kind === "stop").length;
    const card: VisitCard = {
      key: visitKey(v, i),
      visit: v,
      end: visitEnd(v, i === input.visits.length - 1, input, runs, stops > 0),
      items,
      runs,
      questions: items.filter((x) => x.kind === "question").length,
      stops,
      failed: runs.filter((r) => FAILED.has(r.state)).length,
    };
    let round = cards.get(v.round);
    if (!round) {
      const prev = i > 0 ? input.visits[i - 1] : undefined;
      const c = v.commentID ? input.comments.find((x) => x.id === v.commentID) : undefined;
      const verdict = prev ? backVerdict(prev) : undefined;
      const agent = prev
        ? (input.runs.filter((r) => inVisit(prev, r.startedAt)).at(-1)?.agent ??
          verdict?.agent ??
          "")
        : "";
      const reason = v.byPerson ? excerpt(c?.body ?? "", 240) : verdictText(verdict);
      round = {
        n: v.round,
        at: v.at,
        opener: v,
        openedBy: {
          who: v.byPerson ? (c?.author ?? "") : agent,
          whoSource: v.byPerson ? (c?.source ?? "user") : "agent",
          back: !!prev?.next?.back,
          from: v.from,
          reason,
        },
        visits: [],
      };
      cards.set(v.round, round);
    }
    round.visits.push(card);
  });
  return [...cards.values()].sort((a, b) => a.n - b.n);
}

export interface RoundFilter {
  stage: string;
  agent: string;
}

export function filterRounds(rounds: readonly RoundCard[], f: RoundFilter): RoundCard[] {
  const match = (v: VisitCard) =>
    (!f.stage || v.visit.stage === f.stage) &&
    (!f.agent || v.runs.some((r) => r.agent === f.agent));
  return rounds
    .map((r) => ({ ...r, visits: r.visits.filter(match) }))
    .filter((r) => r.visits.length);
}

export function visitForComment(
  visits: readonly Visit[],
  c: { id: string; at: string },
): { key: string; round: number } | null {
  const pick = (i: number) =>
    i >= 0 ? { key: visitKey(visits[i], i), round: visits[i].round } : null;
  if (c.id) {
    const ended = visits.findIndex((v) => v.next?.commentID === c.id);
    if (ended >= 0) return pick(ended);
    const opened = visits.findIndex((v) => v.commentID === c.id);
    if (opened >= 0) return pick(opened);
  }
  return pick(visits.findIndex((v) => inVisit(v, c.at)));
}

export function shownToInclude(
  visits: ReadonlyArray<Pick<Visit, "round">>,
  round: number,
  shown: number,
): number {
  const nums = [...new Set(visits.map((v) => v.round))].sort((a, b) => a - b);
  const at = nums.indexOf(round);
  if (at < 0) return shown;
  const need = nums.length - at;
  return Math.max(shown, Math.ceil(need / ROUND_STEP) * ROUND_STEP);
}

export function pageRounds(
  rounds: readonly RoundCard[],
  shown: number,
  newestFirst: boolean,
): { cards: RoundCard[]; hidden: number } {
  const cards = rounds.slice(-Math.max(shown, 0));
  return {
    cards: newestFirst ? [...cards].reverse() : cards,
    hidden: rounds.length - cards.length,
  };
}

export interface RoundsView {
  ctx: ActivityCtx;
  viewer?: Viewer | null;
  stageLabel: (id: string) => string;
  open: ReadonlySet<string>;
  agentColor?: (agent: string, stage: string) => string;
  noteHTML?: (body: string) => string;
}

function personName(who: string, source: string, viewer?: Viewer | null): string {
  if (!who) return t("lib.activity_rounds.a_person");
  return authorLabel({ author: who, source }, viewer);
}

function agentName(who: string): string {
  return who || t("lib.activity.the_agent");
}

function boldHTML(parts: readonly string[], who: string): string {
  return parts.map((p, i) => (i % 2 ? `<strong>${esc(who)}</strong>` : esc(p))).join("");
}

function plainParts(parts: readonly string[], who: string): string {
  return parts.map((p, i) => (i % 2 ? who : p)).join("");
}

export function visitEndText(
  end: VisitEnd,
  view: Pick<RoundsView, "stageLabel" | "viewer">,
): string {
  const to = end.to ? view.stageLabel(end.to) : "";
  const who = personName(end.who, end.whoSource, view.viewer);
  switch (end.kind) {
    case "passed":
      return t("lib.activity_rounds.end.passed", { stage: to });
    case "agent_back":
      return t("lib.activity_rounds.end.agent_back", { agent: agentName(end.who), stage: to });
    case "person_back":
      return t("lib.activity_rounds.end.person_back", { who, stage: to });
    case "person_moved":
      return t("lib.activity_rounds.end.person_moved", { who, stage: to });
    case "stopped_back":
      return t("lib.activity_rounds.end.stopped_back", { who, stage: to });
    case "stopped_moved":
      return t("lib.activity_rounds.end.stopped_moved", { who, stage: to });
    case "running":
      return t("lib.activity_rounds.end.running");
    case "waiting":
      return t("lib.activity_rounds.end.waiting");
    case "idle":
      return t("lib.activity_rounds.end.idle");
  }
}

const END_LOOK: Record<EndKind, { icon: string; tone: GlyphTone }> = {
  passed: { icon: "check", tone: "ok" },
  agent_back: { icon: "back", tone: "warn" },
  person_back: { icon: "back", tone: "special" },
  person_moved: { icon: "user", tone: "special" },
  stopped_back: { icon: "back", tone: "special" },
  stopped_moved: { icon: "user", tone: "special" },
  running: { icon: "play", tone: "info" },
  waiting: { icon: "user", tone: "warn" },
  idle: { icon: "circle", tone: "quiet" },
};

function roundAgent(r: RoundCard, view: Pick<RoundsView, "stageLabel">): string {
  const who = agentName(r.openedBy.who);
  return r.openedBy.who && r.openedBy.from
    ? t("lib.activity_rounds.why.agent_who", {
        stage: view.stageLabel(r.openedBy.from),
        agent: who,
      })
    : who;
}

function roundWhy(
  r: RoundCard,
  view: Pick<RoundsView, "stageLabel" | "viewer">,
  html: boolean,
): string {
  const stage = view.stageLabel(r.opener.stage);
  const reason = r.openedBy.reason;
  const out = (parts: string[], who: string) =>
    html ? boldHTML(parts, who) : plainParts(parts, who);
  const person = () => personName(r.openedBy.who, r.openedBy.whoSource, view.viewer);
  if (r.n === 1 || !r.openedBy.back) {
    if (r.opener.byPerson && r.openedBy.from) {
      return out(
        reason
          ? tParts("lib.activity_rounds.why.moved_reason", { who: SLOT, stage, reason })
          : tParts("lib.activity_rounds.why.moved", { who: SLOT, stage }),
        person(),
      );
    }
    const started = t("lib.activity_rounds.why.started", { stage });
    return html ? esc(started) : started;
  }
  if (r.opener.byPerson) {
    return out(
      reason
        ? tParts("lib.activity_rounds.why.person_back_reason", { who: SLOT, stage, reason })
        : tParts("lib.activity_rounds.why.person_back", { who: SLOT, stage }),
      person(),
    );
  }
  return out(
    reason
      ? tParts("lib.activity_rounds.why.agent_back_reason", { agent: SLOT, stage, reason })
      : tParts("lib.activity_rounds.why.agent_back", { agent: SLOT, stage }),
    roundAgent(r, view),
  );
}

export function roundWhyText(
  r: RoundCard,
  view: Pick<RoundsView, "stageLabel" | "viewer">,
): string {
  return roundWhy(r, view, false);
}

export function roundWhys(
  rounds: readonly RoundCard[],
  view: Pick<RoundsView, "stageLabel" | "viewer">,
): Map<number, string> {
  const out = new Map<number, string>();
  for (const r of rounds) {
    if (r.n === 1 || !r.openedBy.back) continue;
    const who = r.opener.byPerson
      ? personName(r.openedBy.who, r.openedBy.whoSource, view.viewer)
      : roundAgent(r, view);
    out.set(r.n, r.openedBy.reason ? `${who} · ${r.openedBy.reason}` : who);
  }
  return out;
}

function linkHTML(label: string, attrs: Record<string, string | number | boolean>): string {
  return buttonHTML({ label, variant: "link", attrs });
}

function reasonLinkHTML(id: string, label = t("lib.activity_rounds.reason")): string {
  return id ? linkHTML(label, { "data-reveal-comment": id }) : "";
}

function clockHTML(at: string): string {
  return at
    ? `<time class="comment-time" datetime="${esc(at)}" title="${esc(fmtDate(at))}">${esc(fmtClock(at))}</time>`
    : "";
}

function evHTML(tone: GlyphTone, icon: string, textHTML: string, at: string, link = ""): string {
  return commentNoteHTML({
    icon,
    tone,
    html: `${textHTML} ${link}`.trim(),
    timeHTML: clockHTML(at),
  });
}

const VERDICT_SLACK_MS = 5 * 60 * 1000;
export function runVerdict(run: RunInfo, visit: Visit): VerdictMark | undefined {
  const end = run.finishedAt ? Date.parse(run.finishedAt) + VERDICT_SLACK_MS : Infinity;
  return [...visit.verdicts]
    .reverse()
    .find(
      (x) =>
        (!x.agent || !run.agent || x.agent === run.agent) &&
        x.at >= run.startedAt &&
        Date.parse(x.at) <= end,
    );
}

function runOutcomeHTML(
  run: RunInfo,
  v: VisitCard,
  verdict: VerdictMark | undefined,
  view: RoundsView,
) {
  const end = run.finishedAt ? Date.parse(run.finishedAt) + NEAR_MS : Infinity;
  const stopped = v.items.some(
    (x) => x.kind === "stop" && x.at >= run.startedAt && Date.parse(x.at) <= end,
  );
  if (stopped)
    return badgeHTML(t("lib.activity_rounds.run.stopped"), "warn", {
      shape: "pill",
      dot: "warn",
      attrs: { "data-run-state": run.state },
    });
  if (verdict?.kickBackTo)
    return badgeHTML(
      t("lib.activity_rounds.run.sent_back", { stage: view.stageLabel(verdict.kickBackTo) }),
      "warn",
      { shape: "pill", dot: "warn", attrs: { "data-run-state": run.state } },
    );
  return runPillHTML(run);
}

function runItemHTML(
  run: RunInfo,
  note: KindedComment | undefined,
  v: VisitCard,
  view: RoundsView,
): string {
  const visit = v.visit;
  const agent = agentName(run.agent);
  const start = run.startedAt;
  const end = run.finishedAt;
  const when = start
    ? end
      ? `${fmtDayClock(start)} → ${fmtClock(end)} · ${spanText(Date.parse(end) - Date.parse(start))}`
      : fmtDayClock(start)
    : "";
  const verdict = runVerdict(run, visit);
  const said = verdictText(verdict);
  const leftHTML = note?.body
    ? (view.noteHTML?.(note.body) ?? esc(note.body))
    : said
      ? esc(said)
      : "";
  const pending = run.state === "queued" || run.state === "not_started";
  const color = view.agentColor?.(run.agent, run.stage);
  const links = [
    verdict?.reportId
      ? linkHTML(t("lib.activity_rounds.run.verdict"), { "data-ar-report": verdict.reportId })
      : "",
    pending ? "" : linkHTML(t("lib.activity.run.view_log"), { "data-run-log": run.id }),
    pending ? "" : linkHTML(t("lib.activity.run.open_chat"), { "data-run-chat": run.id }),
    run.state === "queued"
      ? linkHTML(t("lib.activity.run.cancel_wait"), {
          "data-run-cancel": run.id,
          "data-run-agent": run.agent || "",
          "data-run-stage": run.stage ? view.ctx.stageLabel(run.stage) : "",
        })
      : "",
    run.state === "running"
      ? linkHTML(t("lib.activity.run.stop"), { "data-run-stop": run.id, "data-run-n": run.number })
      : "",
  ].join("");
  return commentHTML({
    author: agent,
    avatarHTML: cmAvatarHTML("agent", agent, color),
    tagsHTML: runOutcomeHTML(run, v, verdict, view),
    time: when ? { iso: start, text: when } : undefined,
    bodyHTML: runNoticesHTML(run, view.ctx).join("") + leftHTML,
    afterHTML: links ? `<div class="act-links">${links}</div>` : "",
    attrs: { "data-run": run.id },
  });
}

function itemHTML(x: ActivityItem, v: VisitCard, view: RoundsView): string {
  const c = x.comment;
  const thread = (id: string) => reasonLinkHTML(id, t("lib.activity_rounds.open_thread"));
  switch (x.kind) {
    case "run":
      return x.run ? runItemHTML(x.run, x.note, v, view) : "";
    case "question": {
      if (!c) return "";
      const agent = agentName(c.author ?? "");
      const text = x.reply
        ? boldHTML(
            tParts("lib.activity_rounds.item.question_answered", {
              agent: SLOT,
              who: personName(x.reply.author ?? "", x.reply.source ?? "user", view.viewer),
            }),
            agent,
          )
        : boldHTML(tParts("lib.activity_rounds.item.question", { agent: SLOT }), agent);
      return evHTML("special", "help", text, x.at, thread(c.id));
    }
    case "stop": {
      if (!c) {
        const p = x.event?.payload ?? {};
        const agent = agentName(str(p.agent));
        return evHTML(
          "warn",
          "stop",
          boldHTML(tParts("lib.activity_rounds.item.stop", { agent: SLOT }), agent),
          x.at,
        );
      }
      const agent = agentName(c.author ?? "");
      const reply = x.reply;
      const who = reply ? personName(reply.author ?? "", reply.source ?? "user", view.viewer) : "";
      const decided =
        reply && commentKind(reply) === "decision"
          ? decisionLabel(reply.meta, view.stageLabel).text
          : "";
      const text = reply
        ? decided
          ? boldHTML(
              tParts("lib.activity_rounds.item.stop_decided", {
                agent: SLOT,
                who,
                decision: decided,
              }),
              agent,
            )
          : boldHTML(tParts("lib.activity_rounds.item.stop_answered", { agent: SLOT, who }), agent)
        : boldHTML(tParts("lib.activity_rounds.item.stop", { agent: SLOT }), agent);
      return evHTML("warn", "stop", text, x.at, thread(c.id));
    }
    case "decision": {
      if (!c) return "";
      const d = decisionLabel(c.meta, view.stageLabel);
      const who = personName(c.author ?? "", c.source ?? "user", view.viewer);
      return evHTML(
        "special",
        d.icon.replace(/^i-/, ""),
        boldHTML(tParts("lib.activity_rounds.item.decision", { who: SLOT, decision: d.text }), who),
        x.at,
        reasonLinkHTML(c.id, t("lib.activity_rounds.reason_short")),
      );
    }
    case "comment": {
      if (!c) return "";
      const who = personName(c.author ?? "", c.source ?? "user", view.viewer);
      return evHTML(
        "special",
        "user",
        boldHTML(
          tParts("lib.activity_rounds.item.comment", {
            who: SLOT,
            text: excerpt(c.body ?? "", 120),
          }),
          who,
        ),
        x.at,
        thread(c.id),
      );
    }
    case "relaunch": {
      const e = x.event;
      if (!e) return "";
      const p = e.payload ?? {};
      const stage = str(p.stage) ? view.stageLabel(str(p.stage)) : "";
      const turns = typeof p.turns === "number" ? p.turns : Number(p.turns) || 0;
      const who = personName(e.actor ?? "", "user", view.viewer);
      const parts = turns
        ? tParts("lib.activity_rounds.item.relaunch_turns", { who: SLOT, stage, turns })
        : tParts("lib.activity_rounds.item.relaunch", { who: SLOT, stage });
      return evHTML(
        "special",
        "play",
        boldHTML(parts, who),
        x.at,
        reasonLinkHTML(str(p.comment_id), t("lib.activity_rounds.reason_short")),
      );
    }
    case "access": {
      const e = x.event;
      if (!e) return "";
      const p = e.payload ?? {};
      const cases = Array.isArray(p.cases)
        ? p.cases.filter((k): k is string => typeof k === "string")
        : [];
      const who = personName(e.actor ?? "", "user", view.viewer);
      return evHTML(
        "special",
        "lock",
        boldHTML(
          tParts("lib.activity_rounds.item.access", { who: SLOT, cases: refsText(cases) || "—" }),
          who,
        ),
        x.at,
        reasonLinkHTML(str(p.comment_id), t("lib.activity_rounds.reason_short")),
      );
    }
    case "system": {
      let entry: SystemEntry | null = null;
      if (x.event)
        entry = {
          id: x.event.id,
          at: x.at,
          kind: classifyEvent(x.event.kind) ?? "other",
          event: x.event,
        };
      else if (c) entry = { id: c.id, at: x.at, kind: "note", note: c };
      if (!entry) return "";
      return commentNoteHTML({
        icon: "circle",
        html: systemTextHTML(entry, view.ctx),
        timeHTML: clockHTML(x.at),
      });
    }
  }
}

function visitRowHTML(v: VisitCard, view: RoundsView): string {
  const look = END_LOOK[v.end.kind];
  const marks = [
    v.questions
      ? glyphHTML({
          tone: "special",
          icon: "help",
          size: "sm",
          label: t("lib.activity_rounds.badge.questions", { count: v.questions }),
        })
      : "",
    v.stops
      ? glyphHTML({
          tone: "warn",
          icon: "stop",
          size: "sm",
          label: t("lib.activity_rounds.badge.stopped"),
        })
      : "",
    v.failed
      ? glyphHTML({
          tone: "danger",
          icon: "x",
          size: "sm",
          label: t("lib.activity_rounds.badge.failed", { count: v.failed }),
        })
      : "",
  ].join("");
  const runs =
    v.runs.length > 1
      ? `${esc(t("lib.activity_rounds.badge.runs", { count: v.runs.length }))} · `
      : "";
  const until = v.visit.until ? Date.parse(v.visit.until) : view.ctx.now;
  const when = `${fmtClock(v.visit.at)} · ${spanText(until - Date.parse(v.visit.at))}`;
  const entered =
    v.visit.byPerson && v.visit.from
      ? evHTML(
          "special",
          "user",
          esc(t("lib.activity_rounds.item.moved_here")),
          "",
          reasonLinkHTML(v.visit.commentID ?? "", t("lib.activity_rounds.reason_short")),
        )
      : "";
  const items = v.items.map((x) => itemHTML(x, v, view)).join("");
  const body = entered + items || noteHTML({ text: t("lib.activity_rounds.no_items") });
  return disclosureHTML({
    variant: "row",
    inset: true,
    open: view.open.has(v.key),
    summaryHTML:
      `<span class="rounds-visit">${glyphHTML({ icon: look.icon, tone: look.tone })}` +
      `<span class="disclosure-title"><strong>${esc(view.stageLabel(v.visit.stage))}</strong> · ${esc(visitEndText(v.end, view))}</span></span>`,
    metaHTML: `<span class="rounds-visit-when">${marks}<span title="${esc(fmtDate(v.visit.at))}">${runs}${esc(when)}</span></span>`,
    bodyHTML: `<div class="rounds-items">${body}</div>`,
    attrs: { "data-ar-visit": v.key },
  });
}

function roundCardHTML(r: RoundCard, view: RoundsView): string {
  const title = t("lib.activity_rounds.round", { n: r.n });
  const link = r.opener.byPerson ? reasonLinkHTML(r.opener.commentID ?? "") : "";
  return rowGroupBoxedHTML(
    groupHeadHTML({
      title,
      meta: fmtDayClock(r.at),
      extraHTML: link,
      attrs: { title: fmtDate(r.at) },
    }) +
      noteHTML({ html: roundWhy(r, view, true), cls: "rounds-why" }) +
      `<div class="row-list">${r.visits.map((v) => visitRowHTML(v, view)).join("")}</div>`,
    { id: `ar-round-${r.n}`, attrs: { role: "group", "aria-label": title } },
  );
}

export interface RoundsControls {
  filter: RoundFilter;
  newestFirst: boolean;
  system: boolean;
  shown: number;
  stages: string[];
  agents: string[];
}

export function roundsToolbarHTML(c: RoundsControls, stageLabel: (id: string) => string): string {
  const select = (name: string, label: string, value: string, options: SelectOption[]) =>
    selectHTML({
      size: "sm",
      value,
      options,
      attrs: { "data-ar-filter": name, "aria-label": label },
    });
  const stage = select("stage", t("lib.activity_rounds.filter.stage"), c.filter.stage, [
    { value: "", label: t("lib.activity_rounds.filter.all_stages") },
    ...c.stages.map((s) => ({ value: s, label: stageLabel(s) })),
  ]);
  const agent = c.agents.length
    ? select("agent", t("lib.activity_rounds.filter.agent"), c.filter.agent, [
        { value: "", label: t("lib.activity_rounds.filter.all_agents") },
        ...c.agents.map((a) => ({ value: a, label: a })),
      ])
    : "";
  const order = select(
    "order",
    t("lib.activity_rounds.filter.order"),
    c.newestFirst ? "new" : "old",
    [
      { value: "new", label: t("lib.activity_rounds.filter.newest") },
      { value: "old", label: t("lib.activity_rounds.filter.oldest") },
    ],
  );
  const sys = checkHTML({
    label: t("lib.activity_rounds.filter.system"),
    checked: c.system,
    inputAttrs: { "data-ar-filter": "system" },
  });
  const clear =
    c.filter.stage || c.filter.agent
      ? buttonHTML({
          label: t("lib.activity_rounds.filter.clear"),
          variant: "link",
          attrs: { "data-ar-clear": true },
        })
      : "";
  return `<div class="rounds-tools">${stage}${agent}${order}${sys}${clear}</div>`;
}

export function roundsHTML(
  rounds: readonly RoundCard[],
  c: RoundsControls,
  view: RoundsView,
): string {
  const filtered = filterRounds(rounds, c.filter);
  const { cards, hidden } = pageRounds(filtered, c.shown, c.newestFirst);
  const more =
    hidden || c.shown > ROUND_STEP
      ? `<div class="rounds-more">${
          hidden
            ? buttonHTML({
                label: t("lib.activity_rounds.more", { count: hidden }),
                attrs: { "data-ar-more": true },
              })
            : noteHTML({ tag: "span", text: t("lib.activity_rounds.every_round") })
        }${c.shown > ROUND_STEP ? buttonHTML({ label: t("lib.activity_rounds.less"), variant: "link", attrs: { "data-ar-less": true } }) : ""}</div>`
      : "";
  const list = cards.length
    ? cards.map((r) => roundCardHTML(r, view)).join("")
    : emptyStateHTML({
        size: "inline",
        body: rounds.length ? t("lib.activity_rounds.no_match") : t("lib.activity_rounds.empty"),
      });
  return `<div>${sectionHeadHTML({ title: t("lib.activity_rounds.title"), level: 4, asideHTML: noteHTML({ tag: "span", text: t("lib.activity_rounds.hint") }) })}
    ${roundsToolbarHTML(c, view.stageLabel)}
    <div class="rounds-feed">${c.newestFirst ? "" : more}${list}${c.newestFirst ? more : ""}</div></div>`;
}

export function roundsLegendHTML(): string {
  const entry = (tone: GlyphTone, icon: string, label: string) =>
    `<span class="rounds-legend-item">${glyphHTML({ icon, tone, size: "sm" })}${noteHTML({ tag: "span", text: label })}</span>`;
  return `<div class="rounds-legend">${entry("ok", "check", t("lib.activity_rounds.legend.passed"))}${entry("warn", "back", t("lib.activity_rounds.legend.agent_back"))}${entry("special", "user", t("lib.activity_rounds.legend.person"))}</div>`;
}

export interface CostFacts {
  cost: string;
  runs: number;
  tokens: string;
  span: string;
}

export function costCardsHTML(c: CostFacts): string {
  const tiles = [
    statTileHTML({ size: "sm", value: c.cost, label: t("lib.activity_rounds.cost.spent") }),
    statTileHTML({ size: "sm", value: c.runs, label: t("lib.activity_rounds.cost.runs") }),
    statTileHTML({ size: "sm", value: c.tokens, label: t("lib.activity_rounds.cost.tokens") }),
    statTileHTML({ size: "sm", value: c.span, label: t("lib.activity_rounds.cost.span") }),
  ];
  return `${sectionHeadHTML({ title: t("lib.activity_rounds.cost.title"), level: 4 })}${statGroupHTML(tiles, { label: t("lib.activity_rounds.cost.title") })}`;
}

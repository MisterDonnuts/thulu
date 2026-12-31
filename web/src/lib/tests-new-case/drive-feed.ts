import { t } from "../../i18n";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Choice {
  id: string;
  name: string;
  box: Box;
}

export type Hand = "executor" | "tester" | "person";

export interface Doubt {
  kind: "help" | "checkpoint" | "commit";
  choices: Choice[];
  needsValue: boolean;
  part: string;
}

export interface Drive {
  state: "idle" | "working" | "waiting" | "ended";
  result: string;
  doubt: Doubt | null;
  goal: string;
  answered: Hand | null;
}

export const emptyDrive = (): Drive => ({
  state: "idle",
  result: "",
  doubt: null,
  goal: "",
  answered: null,
});

const str = (v: unknown): string => (typeof v === "string" ? v : "");

const plainPart = (text: string): string => text.replace(/^\d+[).]\s*/, "").replace(/[.\s]+$/, "");

function choicesOf(raw: unknown): Choice[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Array<Partial<Choice> | null>).flatMap((c) =>
    c?.id && c.box ? [{ id: c.id, name: str(c.name), box: c.box }] : [],
  );
}

function doubtOf(d: Record<string, unknown>): Doubt {
  const part = (d.part ?? {}) as { text?: unknown };
  return {
    kind: d.kind === "checkpoint" || d.kind === "commit" ? d.kind : "help",
    choices: choicesOf(d.choices),
    needsValue: d.need === "value",
    part: plainPart(str(part.text)),
  };
}

function goalOf(raw: unknown, before: string): string {
  if (!Array.isArray(raw)) return before;
  const due = (raw as Array<{ text?: unknown; done?: unknown } | null>).find(
    (p) => p && p.done !== true,
  );
  return due ? plainPart(str(due.text)) : "";
}

export function reduceDrive(prev: Drive, data: unknown): Drive {
  const d = (data ?? {}) as Record<string, unknown>;
  switch (d.state) {
    case "started":
      return { ...emptyDrive(), state: "working" };
    case "parts":
      return { ...prev, goal: goalOf(d.parts, prev.goal) };
    case "asking":
    case "decided":
    case "acted":
      return { ...prev, state: "working", doubt: null };
    case "paused":
      return { ...prev, state: "waiting", doubt: doubtOf(d), answered: null };
    case "resumed":
      return {
        ...prev,
        state: "working",
        doubt: null,
        answered: d.kind === "help" ? (d.by === "person" ? "person" : "tester") : null,
      };
    case "ended":
      return { ...prev, state: "ended", doubt: null, answered: null, result: str(d.result) };
    default:
      return prev;
  }
}

export function handOf(d: Drive): Hand {
  if (d.state === "idle" || d.state === "ended") return "tester";
  return d.answered ?? "executor";
}

export function driveText(d: Drive, tester: string): string {
  if (d.state === "waiting" && d.doubt) {
    if (d.doubt.kind === "commit") return t("tests.new.drive.commit", { tester });
    if (d.doubt.kind === "checkpoint")
      return d.doubt.part
        ? t("tests.new.drive.checkpoint", { tester, part: d.doubt.part })
        : t("tests.new.drive.checkpoint_bare", { tester });
    if (d.doubt.needsValue) return t("tests.new.drive.value", { tester });
    return d.doubt.choices.length > 1
      ? t("tests.new.drive.choose")
      : t("tests.new.drive.ask", { tester });
  }
  if (d.state === "ended")
    return d.result === "done" ? t("tests.new.drive.done") : t("tests.new.drive.stuck", { tester });
  return d.state === "working" ? d.goal : "";
}

export interface Tally {
  executor: number;
  tester: number;
  person: number;
}

export function tallyOf(steps: readonly number[], hands: ReadonlyMap<number, Hand>): Tally | null {
  const out: Tally = { executor: 0, tester: 0, person: 0 };
  for (const i of steps) {
    const hand = hands.get(i);
    if (!hand) return null;
    out[hand]++;
  }
  return out;
}

export function tallyText(tally: Tally | null, listOf: (parts: string[]) => string): string {
  if (!tally?.executor) return "";
  const count = tally.executor + tally.tester + tally.person;
  const who = [t("tests.new.tally.executor", { count: tally.executor })];
  if (tally.tester) who.push(t("tests.new.tally.tester", { count: tally.tester }));
  if (tally.person) who.push(t("tests.new.tally.person", { count: tally.person }));
  return t("tests.new.tally.line", { count, who: listOf(who) });
}

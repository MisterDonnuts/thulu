export interface ThreadComment {
  id: string;
  parent_id?: string;
  source?: string;
  author?: string;
}

export interface Thread<C extends ThreadComment> {
  root: C;
  replies: C[];
}

export const FOLDED_REPLIES = 3;

export const RESOLVED_REPLIES = 1;

export function groupThreads<C extends ThreadComment>(comments: C[]): Array<Thread<C>> {
  const threads: Array<Thread<C>> = [];
  const at = new Map<string, number>();
  for (const c of comments) {
    const idx = c.parent_id ? at.get(c.parent_id) : undefined;
    if (idx !== undefined) {
      threads[idx].replies.push(c);
      continue;
    }
    at.set(c.id, threads.length);
    threads.push({ root: c, replies: [] });
  }
  return threads;
}

export function visibleReplies<C>(
  replies: C[],
  expanded: boolean,
  resolved = false,
): { shown: C[]; hidden: number } {
  const keep = resolved ? RESOLVED_REPLIES : FOLDED_REPLIES;
  if (expanded || replies.length <= keep) return { shown: replies, hidden: 0 };
  const hidden = replies.length - keep;
  return { shown: replies.slice(hidden), hidden };
}

export interface MentionEvent {
  kind: string;
  ref_id?: string;
  actor?: string;
  payload?: { agent?: string; thread_id?: string } | null;
}

export interface InflightMention {
  agent: string;
  thread: string;
}

// mention_started and mention_finished both carry the run's instance id in ref_id.
export function inflightMentions(events: MentionEvent[]): InflightMention[] {
  const started = new Map<string, InflightMention>();
  const finished = new Set<string>();
  for (const e of events) {
    if (!e.ref_id) continue;
    if (e.kind === "mention_started") {
      const p = e.payload ?? {};
      const agent = p.agent ?? ((e.actor ?? "").replace(/^agent:/, "") || "agent");
      started.set(e.ref_id, { agent, thread: p.thread_id ?? "" });
    } else if (e.kind === "mention_finished") {
      finished.add(e.ref_id);
    }
  }
  return [...started].filter(([inst]) => !finished.has(inst)).map(([, m]) => m);
}

// The daemon's note that a thread went to the agent. Keep in step with threadAppliedKey in
// internal/api/handle_threads.go.
export const THREAD_SENT_KEY = "api.threads.comments.applied";

// While that note is the thread's last word, offering "Send to" again would hand the agent the
// same thread twice.
export function sentToAgent(th: { replies: ReadonlyArray<{ key?: string }> }): boolean {
  return th.replies[th.replies.length - 1]?.key === THREAD_SENT_KEY;
}

export interface ResumeInput {
  rootID: string;
  // The stop the task waits on, as the daemon's attention names it.
  attention?: { kind?: string; thread_id?: string } | null;
  running: boolean;
  // Who the thread would go to; "" when nobody can take it.
  agent: string;
}

// A reply to the stop the task waits on also resumes the stage: one action, so the person never
// has to send the same words twice. Questions resume on their own; approvals have their own button.
export function resumesOnReply(i: ResumeInput): boolean {
  const att = i.attention;
  if (!att?.thread_id || i.running || !i.agent) return false;
  return att.thread_id === i.rootID && att.kind !== "question" && att.kind !== "approval";
}

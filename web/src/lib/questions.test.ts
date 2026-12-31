// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  allowsOther,
  asksForSecret,
  answerBody,
  answerProblem,
  answerProblemMessage,
  emptyDraft,
  isBlocking,
  packDraft,
  questionFormHTML,
  questionSig,
  questionsByComment,
  recordedAnswer,
  toggleOption,
  unpackDraft,
  type TaskQuestion,
} from "./questions";

const base: TaskQuestion = {
  id: "q1",
  comment_id: "c1",
  agent: "dev",
  kind: "question",
  blocking: true,
  status: "open",
  payload: {
    kind: "question",
    blocking: true,
    context: "Picking the cache layer",
    questions: [
      {
        header: "Cache",
        question: "Which cache?",
        options: [{ label: "Redis", description: "shared" }, { label: "In-process" }],
      },
      {
        header: "Scope",
        question: "Which endpoints?",
        options: [{ label: "/a" }, { label: "/b" }],
        multi_select: true,
        allow_other: false,
      },
    ],
  },
};

describe("questionsByComment", () => {
  it("indexes by the comment the question is drawn on", () => {
    const m = questionsByComment([base, { ...base, id: "q2", comment_id: "c9" }]);
    expect(m.get("c9")?.id).toBe("q2");
    expect(questionsByComment(undefined).size).toBe(0);
  });
});

describe("defaults", () => {
  it("treats a missing blocking flag as blocking, like the tool", () => {
    expect(isBlocking({ ...base, blocking: undefined, payload: {} })).toBe(true);
    expect(isBlocking({ ...base, blocking: false })).toBe(false);
  });

  it("offers free text unless the agent turned it off, and always without options", () => {
    expect(allowsOther({ question: "x", options: [{ label: "a" }] })).toBe(true);
    expect(allowsOther({ question: "x", options: [{ label: "a" }], allow_other: false })).toBe(
      false,
    );
    expect(allowsOther({ question: "x", options: [], allow_other: false })).toBe(true);
  });
});

describe("toggleOption", () => {
  it("keeps one label on a single-choice question", () => {
    let d = emptyDraft(base);
    d = toggleOption(d, 0, "Redis", false);
    d = toggleOption(d, 0, "In-process", false);
    expect(d.selected[0]).toEqual(["In-process"]);
  });

  it("toggles on a multi-select, without touching the old draft", () => {
    const start = emptyDraft(base);
    const a = toggleOption(start, 1, "/a", true);
    const ab = toggleOption(a, 1, "/b", true);
    expect(toggleOption(ab, 1, "/a", true).selected[1]).toEqual(["/b"]);
    expect(start.selected[1]).toEqual([]);
  });
});

describe("answerProblem", () => {
  it("names the first question left without an answer", () => {
    const d = toggleOption(emptyDraft(base), 0, "Redis", false);
    const p = answerProblem(base, d);
    expect(p).toEqual({ reason: "unanswered", index: 1 });
    expect(answerProblemMessage(base, { reason: "unanswered", index: 1 })).toContain("Scope");
  });

  it("asks to write when the question offers nothing to pick", () => {
    const secret = {
      ...base,
      payload: { ...base.payload, questions: [{ header: "Secret", question: "Token?" }] },
    };
    expect(answerProblemMessage(secret, { reason: "unanswered", index: 0 })).toBe(
      'Write an answer for "Secret"',
    );
  });

  it("accepts free text in place of an option", () => {
    const d = toggleOption(emptyDraft(base), 1, "/a", true);
    d.other[0] = "Memcached";
    expect(answerProblem(base, d)).toBeNull();
  });

  it("ignores free text where the agent did not allow it", () => {
    const d = toggleOption(emptyDraft(base), 0, "Redis", false);
    d.other[1] = "all of them";
    expect(answerProblem(base, d)).toEqual({ reason: "unanswered", index: 1 });
  });

  it("takes a blocker's own option as the whole answer", () => {
    const blocker: TaskQuestion = {
      ...base,
      kind: "blocker",
      payload: { questions: [{ question: "Access back?", options: [{ label: "Done" }] }] },
    };
    expect(answerProblem(blocker, emptyDraft(blocker))).toEqual({ reason: "unanswered", index: 0 });
    expect(answerProblem(blocker, toggleOption(emptyDraft(blocker), 0, "Done", false))).toBeNull();
  });
});

describe("answerBody", () => {
  it("sends the contract's shape, trimmed, without empty fields", () => {
    let d = toggleOption(emptyDraft(base), 0, "Redis", false);
    d = toggleOption(d, 1, "/b", true);
    d.other[0] = "  with a TTL  ";
    d.note = "  ";
    expect(answerBody(base, d)).toEqual({
      answers: [
        { question_index: 0, selected: ["Redis"], other: "with a TTL" },
        { question_index: 1, selected: ["/b"] },
      ],
    });
  });

  it("drops labels the question does not offer and keeps the note", () => {
    const d = emptyDraft(base);
    d.selected[0] = ["Gone"];
    d.note = "ship it";
    expect(answerBody(base, d)).toMatchObject({
      answers: [{ question_index: 0, selected: [] }, { question_index: 1 }],
      note: "ship it",
    });
  });
});

describe("recordedAnswer", () => {
  const answers = [{ question_index: 0, selected: ["Redis"] }];
  it("reads the answers array with a top-level note", () => {
    expect(recordedAnswer({ ...base, answers, note: "n" })).toEqual({ answers, note: "n" });
  });
  it("reads the whole stored body", () => {
    expect(recordedAnswer({ ...base, answers: { answers, note: "n" } })).toEqual({
      answers,
      note: "n",
    });
  });
  it("is empty when nothing was recorded", () => {
    expect(recordedAnswer({ ...base, answers: null })).toEqual({ answers: [], note: "" });
  });
});

describe("questionFormHTML", () => {
  it("draws an open form with radios, checkboxes and the Other field", () => {
    const html = questionFormHTML(base, emptyDraft(base));
    const doc = new DOMParser().parseFromString(html, "text/html");
    const cards = [...doc.querySelectorAll(".check-card")];
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((c) => c.querySelector("input[data-q-opt]:not(:disabled)"))).toBe(true);
    expect(html).toContain('type="radio"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('data-q-other="0"');
    expect(html).not.toContain('data-q-other="1"');
    expect(html).toContain("data-q-submit");
    expect(html).toContain("Picking the cache layer");
    expect(html).toContain('<span class="tag tag-sm"><span class="tag-label">Cache</span></span>');
  });

  it("answers a blocker without asking for words on top of its options", () => {
    const html = questionFormHTML({ ...base, kind: "blocker" }, emptyDraft(base));
    expect(html).not.toContain("(required)");
    expect(html).not.toContain("/credentials/");
    expect(questionFormHTML(base, emptyDraft(base))).not.toContain("/credentials/");
  });

  it("folds the note behind Add a note until it is opened or has text", () => {
    const folded = questionFormHTML(base, emptyDraft(base));
    expect(folded).toMatch(/<div><button[^>]*data-q-note-add/);
    expect(folded).toMatch(/<textarea[^>]* data-q-note[^>]* hidden>/);
    for (const d of [
      { ...emptyDraft(base), noteOpen: true },
      { ...emptyDraft(base), note: "use the vault" },
    ]) {
      const open = questionFormHTML(base, d);
      expect(open).toMatch(/<div hidden><button[^>]*data-q-note-add/);
      expect(open).not.toMatch(/<textarea[^>]* data-q-note[^>]* hidden>/);
    }
  });

  it("points a blocker that needs a credential to Credentials", () => {
    const q = { ...base, kind: "blocker", payload: { ...base.payload, needs_credential: true } };
    const html = questionFormHTML(q, emptyDraft(q));
    expect(html).toContain('href="/credentials/"');
    expect(html).toContain("data-q-secret");
  });

  it("escapes what the agent wrote", () => {
    const html = questionFormHTML(
      { ...base, payload: { questions: [{ question: "<img src=x onerror=alert(1)>" }] } },
      emptyDraft(base),
    );
    expect(html).not.toContain("<img");
  });

  it("says what happens when nobody answers a non-blocking question", () => {
    const html = questionFormHTML(
      { ...base, blocking: false, payload: { ...base.payload, default: "use Redis" } },
      emptyDraft(base),
    );
    expect(html).toContain("If nobody answers: <b>use Redis</b>");
  });

  it("calls the default provisional once the task went on with it", () => {
    const q = {
      ...base,
      blocking: false,
      payload: { ...base.payload, default: "use Redis" },
      provisional_default: "use Redis",
    };
    const html = questionFormHTML(q, emptyDraft(q));
    expect(html).toContain("Provisional, until somebody answers:");
    expect(html).not.toContain("If nobody answers:");
    expect(html).toContain("data-q-submit");
    expect(questionSig(q)).not.toBe(questionSig({ ...q, provisional_default: undefined }));
  });
});

describe("a draft as text", () => {
  it("comes back as it was", () => {
    const d = {
      ...toggleOption(emptyDraft(base), 0, "Redis", false),
      other: ["", "only /b"],
      note: "soon",
      noteOpen: true,
    };
    expect(unpackDraft(base, packDraft(d))).toEqual(d);
  });

  it("is blank while nothing was answered", () => {
    expect(packDraft(emptyDraft(base))).toBe("");
    expect(unpackDraft(base, "")).toEqual(emptyDraft(base));
  });

  it("starts over when the text does not fit the question", () => {
    const one = { ...base, payload: { questions: [{ question: "Which cache?" }] } };
    const fits = packDraft({ ...emptyDraft(one), note: "soon" });
    for (const text of ["{", "null", "[]", '{"selected":[[1],[]],"other":["",""],"note":""}', fits])
      expect(unpackDraft(base, text)).toEqual(emptyDraft(base));
  });
});

describe("asksForSecret", () => {
  it("reads the flag and the wording", () => {
    expect(asksForSecret(base)).toBe(false);
    expect(asksForSecret({ ...base, payload: { ...base.payload, needs_credential: true } })).toBe(
      true,
    );
    const q = { ...base, payload: { questions: [{ question: "What is the staging password?" }] } };
    expect(asksForSecret(q)).toBe(true);
  });
});

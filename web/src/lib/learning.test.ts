import { describe, expect, it } from "vitest";
import {
  applies,
  changeHTML,
  proposalRowsHTML,
  ratesHTML,
  reviewsHTML,
  signalsHTML,
  targetText,
  warningsHTML,
  type Proposal,
  type Review,
} from "./learning";
import { curatorText, learningBody } from "./learning-settings";

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: "lp1",
  task_ids: ["t1"],
  target_type: "project_rule",
  target: "p1",
  operation: "patch",
  title: "Seed before e2e",
  new_text: "- Run make seed before e2e.",
  rationale: "Two runs failed without it.",
  signals: [],
  confidence: "high",
  warnings: [],
  status: "pending",
  seen_in: 1,
  created_at: "2026-12-20T10:00:00Z",
  ...over,
});

const projects = new Map([["p1", "Web"]]);

describe("learning proposals", () => {
  it("applies only what Thulu can write", () => {
    expect(applies(proposal())).toBe(true);
    expect(applies(proposal({ target_type: "skill" }))).toBe(true);
    expect(applies(proposal({ target_type: "agent_prompt" }))).toBe(false);
    expect(applies(proposal({ target_type: "team_convention" }))).toBe(false);
  });

  it("names the target with the project's name", () => {
    expect(targetText(proposal(), projects)).toContain("Web");
    expect(
      targetText(proposal({ target_type: "project_doc", name: "seed-db" }), projects),
    ).toContain("seed-db");
    expect(targetText(proposal({ target: "gone" }), projects)).toContain("gone");
  });

  it("marks recurring and warned proposals in the list", () => {
    const html = proposalRowsHTML(
      [proposal({ seen_in: 3, warnings: ["injection"], title: "<b>x</b>" })],
      projects,
      "lp1",
    );
    expect(html).toContain('data-proposal="lp1"');
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("3");
    expect(warningsHTML(proposal({ warnings: ["injection"] }))).toContain("<li>");
    expect(warningsHTML(proposal())).toBe("");
  });

  it("shows the text a patch replaces", () => {
    expect(changeHTML(proposal({ old_text: "old <rule>" }))).toContain("old &lt;rule&gt;");
    expect(changeHTML(proposal({ operation: "delete", target: "learned-x" }))).toContain(
      "learned-x",
    );
  });

  it("names the column a signal came from as the board does", () => {
    const signal = {
      id: "s1",
      task_id: "t1",
      stage: "in_progress",
      type: "mark",
      weight: 1,
      at: "",
      evidence: {},
    };
    const html = signalsHTML(
      "lp1",
      [signal],
      "Evidence",
      new Map([["in_progress", "In progress"]]),
    );
    expect(html).toContain("In progress");
    expect(html).not.toContain("in_progress");
  });

  it("renders a mark's summary and an error's tail", () => {
    const html = signalsHTML(
      "lp1",
      [
        {
          id: "s1",
          task_id: "t1",
          agent: "dev",
          type: "mark",
          weight: 3,
          at: "",
          evidence: {
            mark: {
              kind: "pitfall",
              summary: "Seed first",
              why_useful: "e2e fails",
              scope: "project",
            },
          },
        },
        {
          id: "s2",
          task_id: "t1",
          type: "error_fix",
          weight: 3,
          at: "",
          evidence: { input: "make e2e", fix: "make seed", error: "no rows" },
        },
      ],
      "Evidence",
    );
    expect(html).toContain("Seed first");
    expect(html).toContain("make seed");
    expect(html).toContain("no rows");
  });

  it("folds reviews that ended the same way and keeps the whole error", () => {
    const review = (id: string, over: Partial<Review> = {}): Review => ({
      id,
      status: "failed",
      score: 4,
      cost_usd: 0,
      lessons: 0,
      error: "first line\nsecond line",
      created_at: "2026-12-20T10:00:00Z",
      ...over,
    });
    const html = reviewsHTML(
      "t1",
      [review("r1"), review("r2"), review("r3", { status: "done", error: "", lessons: 2 })],
      "Reviews",
    );
    expect(html.match(/data-log-entry=/g)).toHaveLength(2);
    expect(html).toContain("×2");
    expect(html).toContain("second line");
  });

  it("leaves the acceptance blank until something was decided", () => {
    const html = ratesHTML(
      [{ key: "skill", approved: 0, rejected: 0, expired: 0, pending: 2, acceptance: 0 }],
      { label: "By target", first: "Where", name: (k) => k },
    );
    expect(html).toContain("—");
  });
});

describe("learning settings body", () => {
  const cur = {
    enabled: false,
    marks_enabled: true,
    trigger_score: 3,
    curator_profile: "",
    curator_model: "",
    monthly_budget_usd: 10,
    max_marks_per_run: 3,
    auto_apply: false,
  };

  it("sends only what changed", () => {
    expect(
      learningBody(cur, {
        enabled: true,
        marks_enabled: true,
        auto_apply: false,
        trigger_score: "3",
        monthly_budget_usd: "2.5",
        max_marks_per_run: "3",
        curator_profile: "",
        curator_model: " claude-haiku-5-5 ",
      }),
    ).toEqual({ enabled: true, monthly_budget_usd: 2.5, curator_model: "claude-haiku-5-5" });
  });

  it("ignores blank numbers and truncates whole ones", () => {
    expect(
      learningBody(cur, {
        enabled: false,
        marks_enabled: true,
        auto_apply: false,
        trigger_score: "",
        monthly_budget_usd: "10",
        max_marks_per_run: "4.7",
        curator_profile: "",
        curator_model: "",
      }),
    ).toEqual({ max_marks_per_run: 4 });
  });
});

describe("curatorText", () => {
  it("names who drafts the next lessons, or how to get one", () => {
    expect(curatorText({ via: "agent", name: "thulu-curator" })).toContain("thulu-curator");
    expect(curatorText({ via: "profile", name: "Anthropic", model: "claude-haiku-5-5" })).toBe(
      "Anthropic · claude-haiku-5-5",
    );
    expect(curatorText({ via: "none" })).toContain("thulu-curator");
    expect(curatorText(undefined)).toBe(curatorText({ via: "none" }));
  });
});

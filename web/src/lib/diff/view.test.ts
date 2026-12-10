import { describe, expect, it } from "vitest";

import { t } from "../../i18n";
import { esc } from "../ui";
import { buildTree, type DiffFile, type DiffMine, type DiffProject } from "./model";
import {
  approveBarHTML,
  cardHTML,
  foldNote,
  lockedSinceText,
  pickerHTML,
  pickerLabel,
  projectChipsHTML,
  projectNoticeHTML,
  rangeHTML,
  rangeNoticesHTML,
  num,
  sinceBannerHTML,
  snapshotHTML,
  summaryBarHTML,
  treeHTML,
  whenText,
  type CardView,
} from "./view";

function file(path: string, over: Partial<DiffFile> = {}): DiffFile {
  return {
    path,
    status: "M",
    added: 2,
    deleted: 1,
    blob: "b",
    binary: false,
    old_size: 0,
    new_size: 0,
    generated: false,
    locked: false,
    locked_changed: false,
    ...over,
  };
}

function project(over: Partial<DiffProject> = {}): DiffProject {
  return {
    project_id: "p1",
    name: "auth-api",
    base: { branch: "main", sha: "a".repeat(40) },
    head: { branch: "task-abc", sha: "b".repeat(40), at: null },
    on_runner: false,
    from: null,
    from_missing: false,
    from_rebased: false,
    commits: 1,
    added: 0,
    deleted: 0,
    error: null,
    files: [],
    ...over,
  };
}

const ctx = { others: [], range: "all" as const, mineLabel: "" };
const err = (code: string) => ({ error: "x", code });

describe("projectNoticeHTML", () => {
  it("names the missing branch, with the runner hint and the Activity link on a runner", () => {
    const daemon = projectNoticeHTML(
      project({ error: err("api.diff.errors.branch_missing") }),
      ctx,
    );
    expect(daemon).toContain(esc(t("tasks.diff.notices.branch_missing_title")));
    expect(daemon).toContain('<code class="code-inline">task-abc</code>');
    expect(daemon).not.toContain("data-df-activity");
    const runner = projectNoticeHTML(
      project({ on_runner: true, error: err("api.diff.errors.branch_missing") }),
      ctx,
    );
    expect(runner).toContain("data-df-activity");
    expect(runner).toContain(esc(t("tasks.diff.notices.see_activity")));
  });

  it("gives every other error code its own sentence", () => {
    const codes: Array<[string, string]> = [
      [
        "api.diff.errors.no_default_commit",
        t("tasks.diff.notices.no_default_commit", { project: "auth-api" }),
      ],
      [
        "api.diff.errors.code_on_runner",
        t("tasks.diff.notices.code_on_runner", { project: "auth-api" }),
      ],
      [
        "api.diff.errors.repo_missing",
        t("tasks.diff.notices.repo_missing", { project: "auth-api" }),
      ],
      ["api.diff.errors.git_failed", t("tasks.diff.notices.git_failed", { project: "auth-api" })],
      ["api.diff.errors.busy", t("tasks.diff.notices.busy")],
      ["something.new", t("tasks.diff.notices.git_failed", { project: "auth-api" })],
    ];
    for (const [code, want] of codes) {
      const html = projectNoticeHTML(project({ error: err(code) }), ctx);
      expect(html).toContain(esc(want));
    }
  });

  it("says a clean project changes nothing and points at the others", () => {
    const html = projectNoticeHTML(project(), { ...ctx, others: ["shop-web"] });
    expect(html).toContain(esc(t("tasks.diff.project_clean_title", { project: "auth-api" })));
    expect(html).toContain("shop-web");
    const alone = projectNoticeHTML(project(), ctx);
    expect(alone).toContain(esc(t("tasks.diff.notices.no_changes_title")));
  });
});

describe("project chips and range", () => {
  it("shows a clean project's chip as without changes", () => {
    const html = projectChipsHTML(
      [project({ files: [file("a")] }), project({ project_id: "p2", name: "b" })],
      "p1",
      "",
    );
    expect(html).toContain(t("tasks.diff.project_clean"));
    expect(html).toContain('aria-pressed="true"');
  });

  it("hides the range toggle without an approval of mine and counts its files", () => {
    expect(rangeHTML("all", null)).toBe("");
    const mine: DiffMine = {
      approval_id: "a",
      label: "Push y PR",
      decided_at: null,
      files: 3,
      rebased: false,
    };
    const html = rangeHTML("since", mine);
    expect(html).toContain(t("tasks.diff.range.since"));
    expect(html).toMatch(/count-warn[^>]*>3</);
  });
});

describe("since banner", () => {
  it("adds the locked warning in its three forms", () => {
    expect(lockedSinceText(1, 1)).toBe(t("tasks.diff.since.locked_one_of_one"));
    expect(lockedSinceText(3, 1)).toBe(t("tasks.diff.since.locked_one"));
    expect(lockedSinceText(3, 2)).toBe(t("tasks.diff.since.locked_many", { count: 2 }));
    expect(lockedSinceText(3, 0)).toBe("");
  });

  it("prints today's clock for an approval from today", () => {
    const now = new Date(2026, 11, 9, 12, 0);
    expect(whenText(new Date(2026, 11, 9, 6, 59).toISOString(), now)).toBe(
      t("tasks.diff.since.today", { time: "06:59" }),
    );
    const mine: DiffMine = {
      approval_id: "a",
      label: "Push y PR",
      decided_at: null,
      files: 1,
      rebased: false,
    };
    const html = sinceBannerHTML(mine, "a643dc4ffff", [file("x", { locked: true })], now);
    expect(html).toContain("<strong>Push y PR</strong>");
    expect(html).toContain("a643dc4<");
    expect(html).toContain(t("tasks.diff.since.locked_one_of_one"));
  });
});

describe("cards", () => {
  const view: CardView = {
    open: false,
    seen: false,
    loading: false,
    failed: false,
    range: "all",
    full: false,
    stageLabel: (id) => (id === "tests" ? "Diseño de tests" : id),
  };

  it("explains why a card is folded", () => {
    expect(
      foldNote(file("a", { locked: true, locked_stage: "tests" }), "all", view.stageLabel),
    ).toBe(t("tasks.diff.notes.locked", { stage: "Diseño de tests" }));
    expect(foldNote(file("a", { status: "D", deleted: 40 }), "all", view.stageLabel)).toBe(
      t("tasks.diff.notes.deleted", { count: 40, lines: num(40) }),
    );
    expect(foldNote(file("a", { generated: true }), "all", view.stageLabel)).toBe(
      t("tasks.diff.notes.generated"),
    );
    expect(foldNote(file("a"), "all", view.stageLabel)).toBe("");
  });

  it("says a locked test already changed instead of what happens if it changes", () => {
    const f = file("a", { locked: true, locked_changed: true, locked_stage: "tests" });
    expect(foldNote(f, "all", view.stageLabel)).toBe(
      t("tasks.diff.notes.locked_changed", { stage: "Diseño de tests" }),
    );
    expect(foldNote(f, "since", view.stageLabel)).toBe(
      t("tasks.diff.notes.locked_changed", { stage: "Diseño de tests" }),
    );
  });

  // The open card showed only the badge; the note saying the task stopped was on the fold only.
  it("tells why the task stopped on the open card of a locked test that changed", () => {
    const f = file("a", { locked: true, locked_changed: true, locked_stage: "tests" });
    const note = esc(t("tasks.diff.notes.locked_changed", { stage: "Diseño de tests" }));
    const open = cardHTML(f, { ...view, open: true });
    expect(open).toContain(note);
    expect(open).not.toContain(t("tasks.diff.show_diff"));
    const other = cardHTML(file("b", { locked: true, locked_stage: "tests" }), {
      ...view,
      open: true,
    });
    expect(other).not.toContain("df-shutnote");
  });

  it("formats the line count of a file too large to show", () => {
    const f = file("a", { omitted: "too_large", added: 25000, deleted: 0 });
    const note = foldNote(f, "all", view.stageLabel);
    expect(note).toBe(t("tasks.diff.notes.too_large", { count: 25000, lines: num(25000) }));
    expect(note).not.toContain("25000");
  });

  it("shows no line counters on a binary card", () => {
    const html = cardHTML(file("i.png", { binary: true, added: 0, deleted: 0 }), view);
    expect(html).not.toContain("df-ct");
    expect(cardHTML(file("a.ts"), view)).toContain("df-ct");
  });

  it("reserves the rows of an unpainted patch", () => {
    const f = file("a", { patch: "@@ -1 +1 @@\n-a\n+b\n" });
    expect(cardHTML(f, { ...view, open: true })).toContain('style="--df-est:57px"');
  });

  it("badges a locked test that changed differently from one that did not", () => {
    expect(cardHTML(file("a", { locked: true }), view)).toContain(t("tasks.diff.badges.locked"));
    const changed = cardHTML(file("a", { locked: true, locked_changed: true }), view);
    expect(changed).toContain(t("tasks.diff.badges.locked_changed"));
    expect(changed).toContain("badge-warn");
  });

  it("offers the rest of a truncated patch until path mode loaded it", () => {
    const f = file("a", {
      patch: "@@ -1 +1 @@\n-a\n+b\n",
      truncated: true,
      shown_lines: 2,
      added: 10,
      deleted: 10,
    });
    expect(cardHTML(f, { ...view, open: true })).toContain("data-df-load");
    expect(cardHTML(f, { ...view, open: true, full: true })).not.toContain("data-df-load");
  });

  it("says a runner file's rest stays on the machine and offers nothing to load", () => {
    const cut = file("a", {
      patch: "@@ -1 +1 @@\n-a\n+b\n",
      truncated: true,
      shown_lines: 2,
      added: 10,
      deleted: 10,
    });
    const open = cardHTML(cut, { ...view, open: true, onMachine: true });
    expect(open).not.toContain("data-df-load");
    expect(open).toContain(esc(t("tasks.diff.capped_machine", { shown: "2", total: "20" })));
    const kept = file("big.json", { added: 30000, deleted: 0, omitted: "on_machine" });
    const note = t("tasks.diff.notes.on_machine", { count: 30000, lines: num(30000) });
    expect(foldNote(kept, "all", view.stageLabel)).toBe(note);
    const card = cardHTML(kept, { ...view, open: true, onMachine: true });
    expect(card).toContain(esc(note));
    expect(card).not.toContain("data-df-load");
    const large = file("huge.ts", { added: 9000, deleted: 0, omitted: "too_large" });
    expect(cardHTML(large, { ...view, open: true, onMachine: true })).not.toContain("data-df-load");
    expect(cardHTML(large, { ...view, open: true })).toContain("data-df-load");
  });
});

describe("runner snapshots", () => {
  const off = (canEdit: boolean) =>
    projectNoticeHTML(
      project({ error: err("api.diff.errors.snapshots_off"), can_edit_project: canEdit }),
      ctx,
    );

  it("links a person who may edit the project to the setting, and only them", () => {
    expect(off(true)).toContain(
      esc(t("tasks.diff.notices.snapshots_off", { project: "auth-api" })),
    );
    expect(off(true)).toContain('href="/project/?id=p1#show-changes"');
    expect(off(false)).toContain(
      esc(t("tasks.diff.notices.snapshots_off", { project: "auth-api" })),
    );
    expect(off(false)).not.toContain("show-changes");
  });

  it("says when changes arrive and names the runner to update", () => {
    const pending = projectNoticeHTML(
      project({ error: err("api.diff.errors.snapshot_pending") }),
      ctx,
    );
    expect(pending).toContain(
      esc(t("tasks.diff.notices.snapshot_pending", { project: "auth-api" })),
    );
    const old = projectNoticeHTML(
      project({ error: err("api.diff.errors.runner_outdated"), runner: "ana-mac" }),
      ctx,
    );
    expect(old).toContain(
      esc(t("tasks.diff.notices.runner_outdated_title", { runner: "ana-mac" })),
    );
    expect(old).toContain(
      esc(t("tasks.diff.notices.runner_outdated", { project: "auth-api", runner: "ana-mac" })),
    );
  });

  it("prints the run's clock and commit, and warns when the task moved on", () => {
    const now = new Date(2026, 11, 10, 18, 0);
    const at = new Date(2026, 11, 10, 14, 32).toISOString();
    const line = snapshotHTML(project({ snapshot: { at, commit: "abc1234def" } }), now);
    expect(line).toContain(
      esc(t("tasks.diff.snapshot.line_today", { time: "14:32", commit: "abc1234" })),
    );
    expect(line).not.toContain("callout");
    const stale = snapshotHTML(
      project({ snapshot: { at, commit: "abc1234def", latest: "fff9999aaa" } }),
      now,
    );
    expect(stale).toContain(esc(t("tasks.diff.snapshot.stale", { latest: "fff9999" })));
    expect(snapshotHTML(project())).toBe("");
  });

  it("says the machine did not send the range since the approval", () => {
    const p = project({ from_missing: true, from_unavailable: true });
    expect(rangeNoticesHTML(p, "since")).toContain(
      esc(t("tasks.diff.notices.from_unavailable", { project: "auth-api" })),
    );
    expect(rangeNoticesHTML({ ...p, from_unavailable: false }, "since")).toContain(
      esc(t("tasks.diff.notices.from_missing", { project: "auth-api" })),
    );
  });
});

describe("approval bar", () => {
  const a = {
    id: "ap1",
    label: "Push y PR",
    reason: "al aprobar, Thulu sube la rama",
    checksHold: "",
    effect: "",
  };

  it("has no buttons in a read-only session", () => {
    const html = approveBarHTML(a, 1, 3, true);
    expect(html).toContain(t("tasks.diff.approve.pending"));
    expect(html).not.toContain("data-df-approve");
    expect(html).not.toContain("data-df-request");
  });

  it("labels the approve button with the verb alone; the label is in the bar text", () => {
    const html = approveBarHTML({ ...a, label: "Push y PR aprobados" }, 0, 3, false);
    expect(html).toContain(`>${t("tasks.diff.approve.approve")}<`);
    expect(html.match(/Push y PR aprobados/g)).toHaveLength(1);
  });

  it("holds the approve button while checks run", () => {
    const html = approveBarHTML({ ...a, checksHold: "Esperando checks" }, 0, 3, false);
    expect(html).toMatch(/data-df-approve[^>]*|disabled/);
    expect(html).toContain('title="Esperando checks"');
    expect(html).toContain(t("tasks.diff.seen_count", { seen: "0", total: "3" }));
  });
});

describe("phone picker", () => {
  it("labels the button with the file count", () => {
    expect(pickerLabel(34)).toBe(t("tasks.diff.picker", { count: 34 }));
    const html = pickerHTML(34, "", false);
    expect(html).toContain(pickerLabel(34));
    expect(html).toContain('aria-expanded="false"');
  });
});

describe("numbers", () => {
  it("groups four-digit counts in Spanish as well as five-digit ones", () => {
    expect(num(1048, "es")).toBe("1.048");
    expect(num(25000, "es")).toBe("25.000");
    expect(num(1048, "en")).toBe("1,048");
    expect(num(999, "es")).toBe("999");
  });

  it("formats the summary bar's counts", () => {
    const f = file("a", { added: 1347, deleted: 1048 });
    const html = summaryBarHTML(project({ files: [f] }), [f], {
      style: "unified",
      phone: false,
      anyOpen: true,
    });
    expect(html).toContain(`+${num(1347)}`);
    expect(html).toContain(`−${num(1048)}`);
  });
});

describe("tree", () => {
  const opts = { filter: "", closedDirs: new Set<string>(), isSeen: () => false, cur: "" };

  it("says so when the filter matches no file", () => {
    const root = buildTree([file("src/a.ts"), file("src/b.ts")]);
    expect(treeHTML(root, { ...opts, filter: "zzzz" })).toContain(t("tasks.diff.filter_empty"));
    expect(treeHTML(root, { ...opts, filter: "a.ts" })).not.toContain(t("tasks.diff.filter_empty"));
  });

  it("adds up a folder's counters from the files the filter leaves listed", () => {
    const root = buildTree([
      file("src/app/guards/auth.guard.ts", { added: 325, deleted: 52 }),
      file("src/app/pages/home.ts", { added: 3000, deleted: 996 }),
      file("src/main.ts", { added: 25000, deleted: 0 }),
    ]);
    const dirs = (html: string) =>
      [
        ...html.matchAll(
          /data-df-dir="([^"]+)"[\s\S]*?<span class="df-ct">(.*?)<\/span><\/button>/g,
        ),
      ].map((m) => [
        m[1],
        m[2]
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
      ]);
    const all = dirs(treeHTML(root, opts));
    expect(all[0][1]).toBe(`+${num(28325)} −${num(1048)}`);
    for (const [, ct] of dirs(treeHTML(root, { ...opts, filter: "guard" })))
      expect(ct).toBe(`+${num(325)} −${num(52)}`);
  });

  it("hides the counters of a folder whose files have no lines", () => {
    const root = buildTree([file("icon/f.png", { binary: true, added: 0, deleted: 0 })]);
    expect(treeHTML(root, opts)).not.toMatch(/\+0/);
  });

  // Inside the truncating name the lock fell past the ellipsis on every locked file at 248 px.
  it("puts a locked file's lock after its name, outside the part that truncates", () => {
    const root = buildTree([file("src/deep-link-handler.spec.ts", { locked: true })]);
    const html = treeHTML(root, opts);
    const name = html.match(/<span class="df-nm">([^<]*)<\/span>/g) ?? [];
    expect(name.at(-1)).toBe('<span class="df-nm">deep-link-handler.spec.ts</span>');
    expect(html).toMatch(/<span class="df-nmw"><span class="df-nm">[^<]*<\/span><svg[^>]*df-lk/);
  });
});

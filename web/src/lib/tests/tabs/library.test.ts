// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { NOW, library } from "../fixtures.test";
import { Selection } from "../selection";
import {
  barLift,
  caseRowHTML,
  chipsHTML,
  deleteMessage,
  emptyLibraryHTML,
  envMarkHTML,
  featureMenuEntries,
  filterOf,
  groupHTML,
  isLibraryEmpty,
  listHTML,
  selectionBarHTML,
  toolbarHTML,
  type LibraryView,
} from "./library";

function view(over: Partial<LibraryView> = {}): LibraryView {
  return {
    projectId: "p1",
    data: library(),
    filter: "all",
    q: "",
    sel: new Selection(() => undefined),
    canWrite: true,
    isPerson: true,
    renaming: "",
    now: NOW,
    ...over,
  };
}

describe("Biblioteca", () => {
  it("reads the filter from the URL", () => {
    expect(filterOf(new URLSearchParams("filter=failing"))).toBe("failing");
    expect(filterOf(new URLSearchParams("filter=nope"))).toBe("all");
  });

  it("groups cases by feature with a pass count and a meter", () => {
    const html = listHTML(view());
    expect(html).toContain("Sign-in");
    expect(html).toContain("1 of 2 pass");
    expect(html).toContain("meter-bar");
    expect(html).toContain("No feature");
  });

  it("offers Nuevo caso with the feature for a feature without cases", () => {
    const v = view();
    const html = groupHTML(v.data.features[1], v);
    expect(html).toContain("No cases test Downloads yet.");
    expect(html).toContain('href="/tests/?project=p1&amp;feature=f2#new"');
  });

  it("hides empty groups while a filter or a search is on", () => {
    const v = view({ q: "x" });
    expect(groupHTML(v.data.features[1], v)).toBe("");
  });

  it("draws a dashed mark where a case does not run", () => {
    const envs = library().environments;
    const off = envMarkHTML({ environment_id: "e2", runs_here: false, outcome: null }, envs);
    expect(off).toContain("tag-dashed");
    expect(off).toContain("Prod");
    expect(off).toContain('title="Production: does not run"');
    const on = envMarkHTML({ environment_id: "e1", runs_here: true, outcome: "fail" }, envs);
    expect(on).toContain("tp-em-bad");
  });

  it("marks a case without a take and a picked row", () => {
    const v = view();
    v.sel.toggle("4");
    const html = caseRowHTML(v.data.no_feature[1], v);
    expect(html).toContain("not recorded");
    expect(html).toContain("tp-lr-on");
    expect(html).toContain('href="/tests/?project=p1#case-EV-4"');
  });

  it("draws the group checkbox in three states", () => {
    const v = view();
    v.sel.toggle("1");
    expect(groupHTML(v.data.features[0], v)).toContain("data-tp-ind");
    v.sel.toggle("2");
    expect(groupHTML(v.data.features[0], v)).toMatch(
      /data-tp-group="1,2"[^>]*checked|checked[^>]*data-tp-group="1,2"/,
    );
  });

  it("shows the archived chip only when there are archived cases", () => {
    const d = library();
    expect(chipsHTML(d, "all")).not.toContain("Archived");
    d.counts.archived = 2;
    expect(chipsHTML(d, "all")).toContain("Archived");
  });

  it("shows the action bar with the count of picked cases", () => {
    expect(selectionBarHTML(0, true)).toBe("");
    const html = selectionBarHTML(3, false, "No env");
    expect(html).toContain("3 cases picked");
    expect(html).toContain("Run now");
    expect(html).toContain('title="No env"');
    // One caret: the action bar draws it for the menu trigger, the button adds no chevron.
    expect(html).not.toContain("#i-chevron-down");
    expect(html).toContain('aria-haspopup="menu"');
  });

  it("lifts the toasts by the bar's real top, wrapped or resting above the page's padding", () => {
    // A phone: the bar wraps to two rows and rides the bottom edge.
    expect(barLift({ top: 711, bottom: 796 }, 844)).toBe(133);
    // 1440x560 at the end of the list: the bar rests 49 px above the bottom.
    expect(barLift({ top: 455, bottom: 511 }, 560)).toBe(105);
    // Off the window: the toasts keep their place.
    expect(barLift({ top: 934, bottom: 1019 }, 844)).toBe(0);
    expect(barLift({ top: -90, bottom: -5 }, 844)).toBe(0);
  });

  it("says what deleting a feature does, also when it has no cases", () => {
    expect(deleteMessage(0)).toBe("It has no cases.");
    expect(deleteMessage(1)).toBe("Its case moves to No feature.");
    expect(deleteMessage(3)).toBe("Its 3 cases move to No feature.");
  });

  it("offers Nueva funcionalidad only inside a project", () => {
    expect(toolbarHTML({ projectId: "p1", q: "", canWrite: true })).toContain("data-tp-feat-new");
    expect(toolbarHTML({ projectId: "none", q: "", canWrite: true })).not.toContain(
      "data-tp-feat-new",
    );
  });

  it("knows an empty library from a filtered one", () => {
    const d = library();
    d.counts = { all: 0, failing: 0, archived: 0 };
    expect(isLibraryEmpty(d, "all", "")).toBe(true);
    expect(isLibraryEmpty(d, "failing", "")).toBe(false);
    expect(emptyLibraryHTML("p1", 4, true)).toContain("Review 4 candidates");
  });

  it("disables the critical flag for an API key", () => {
    const v = view({ isPerson: false });
    const entries = featureMenuEntries(v.data.features[0], v);
    const crit = entries.find((e) => "title" in e && e.title === "Remove critical");
    expect(crit && "disabled" in crit && crit.disabled).toBe(true);
  });
});

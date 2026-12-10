// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { CasePage } from "../../tests-api";
import { NOW, casePage } from "../fixtures.test";
import {
  bandFor,
  caseHome,
  casePageHTML,
  causeText,
  headHTML,
  metaLineHTML,
  moreEntries,
  notFoundHTML,
  originHTML,
  passesBefore,
  resultBarHTML,
  runButtonHTML,
  worstOutcome,
  type CaseView,
} from "./case";

function view(over: Partial<CaseView> = {}): CaseView {
  return {
    projectId: "p1",
    data: casePage(),
    envId: "e1",
    canWrite: true,
    running: false,
    now: NOW,
    ...over,
  };
}

// The fixture always has a selected run; a missing one fails the test that needs it.
function sel(d: CasePage): NonNullable<CasePage["selected"]> {
  if (!d.selected) throw new Error("fixture without a selected run");
  return d.selected;
}

const text = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d.textContent.replace(/\s+/g, " ").trim();
};

describe("case page band", () => {
  it("tells a failed check's story", () => {
    const b = bandFor(view());
    expect(b.tone).toBe("danger");
    expect(b.title).toBe("Failed today 03:00 in Nightly");
    expect(b.metaParts).toEqual(["Staging", "48 s", "1 of 2 checks"]);
    const body = text(b.bodyHTML ?? "");
    expect(body).toContain("It passed the 3 runs before.");
    expect(body).toContain("there was a deploy: web-app@8c1f2a0.");
    expect(body).toContain("Thulu opened SHOP-3051 to look into it.");
    expect(body).toContain("The check of step 2 failed: “The session is kept for 4242”.");
    expect(b.actionsHTML).toContain("Open SHOP-3051");
    expect(b.actionsHTML).toContain('href="https://github.com/acme/app/commit/8c1f2a0"');
  });

  it("says passed with the checks", () => {
    const d = casePage();
    sel(d).band = { ...sel(d).band, outcome: "pass", code: "passed" };
    const b = bandFor(view({ data: d }));
    expect(b.tone).toBe("ok");
    expect(b.title).toBe("Passed today 03:00");
    expect(b.metaParts?.[1]).toBe("Nightly");
  });

  it("says what a blocked run lacked", () => {
    const d = casePage();
    sel(d).band = {
      ...sel(d).band,
      outcome: "blocked",
      code: "blocked",
      args: { need_kind: "account" },
      since: d.results[0].history[2].at,
    };
    const b = bandFor(view({ data: d }));
    expect(b.tone).toBe("warn");
    expect(b.title).toBe("Blocked since yesterday 03:00: a test account is missing");
    expect(b.actionsHTML).toContain('href="/credentials/"');
  });

  it("does not blame the case when the app did not open", () => {
    const d = casePage();
    sel(d).band = {
      ...sel(d).band,
      outcome: "not_run",
      code: "app_unavailable",
      args: { cause: "app_unavailable" },
    };
    sel(d).run.failures = [{ step: 1, kind: "goto", label: "", error: "net::ERR" }];
    const b = bandFor(view({ data: d }));
    expect(b.tone).toBe("muted");
    expect(b.title).toBe("Could not run on 12/09: the app did not open");
    expect(text(b.bodyHTML ?? "")).toContain("It stopped before step 2");
    expect(b.actionsHTML).toContain("See the environment");
    expect(b.actionsHTML).toContain("Run again");
    expect(causeText("weird")).toBe("the runner failed");
  });

  it("calls a flaky case flaky", () => {
    const d = casePage();
    sel(d).band = { ...sel(d).band, outcome: "flaky" };
    expect(bandFor(view({ data: d })).title).toBe("Flaky since today 03:00");
  });

  it("says why a case not safe for production does not run there", () => {
    const b = bandFor(view({ envId: "e2", data: casePage({ selected: null }) }));
    expect(b.title).toBe("Doesn't run on Production");
    expect(text(b.bodyHTML ?? "")).toContain("not marked safe for production");
    expect(b.actionsHTML ?? "").not.toContain("Run now");
    const html = casePageHTML(view({ envId: "e2", data: casePage({ selected: null }) }), 0);
    expect(text(html)).not.toContain("not reached");
    expect(html).not.toContain("tp-st-off");
  });

  it("shows a case that never ran", () => {
    const b = bandFor(view({ data: casePage({ selected: null, steps: [] }) }));
    expect(b.title).toBe("Has not run yet");
    expect(b.actionsHTML).toContain("Run now");
  });
});

describe("case page parts", () => {
  it("counts passes in a row before the run", () => {
    const h = casePage().results[0].history;
    expect(passesBefore(h, "r9")).toBe(3);
    expect(passesBefore(h, "r6")).toBe(0);
  });

  it("takes the worst latest outcome", () => {
    expect(worstOutcome(casePage().results)).toBe("fail");
    expect(worstOutcome([])).toBeNull();
  });

  it("writes the meta line with the collections token", () => {
    const html = metaLineHTML(view());
    expect(text(html)).toContain("Runs on Staging and Production");
    expect(html).toContain("token-sm");
    expect(text(html)).toContain("Smoke and Nightly");
    expect(text(html)).toContain("QA_EMAIL, QA_PASSWORD");
    const none = casePage({ secrets_used: [], collections: [] });
    expect(text(metaLineHTML(view({ data: none })))).toContain(
      "Account: None: tests without signing in",
    );
    expect(text(metaLineHTML(view({ data: none })))).toContain("none");
  });

  it("offers to record a case without a take, and to record again one with it", () => {
    expect(text(headHTML(view()))).toContain("Record again with the agent");
    const page = casePage();
    const fresh: CasePage = {
      ...page,
      case: { ...page.case, has_take: false, status: "draft" as const },
    };
    const html = text(headHTML(view({ data: fresh })));
    expect(html).toContain("Record with the agent");
    expect(html).not.toContain("Record again");
  });

  it("draws env chips and square buttons with the selected run pressed", () => {
    const html = resultBarHTML(view());
    expect(html).toContain('data-tp-env="e2"');
    expect(html).toContain('data-tp-run="r9"');
    expect(html).toMatch(/data-tp-run="r9"[^>]*aria-pressed="true"/);
    const one = casePage();
    one.results = [one.results[0]];
    expect(text(resultBarHTML(view({ data: one })))).toContain("Runs only on Staging");
    // Ran on one env but runs nowhere from now on: say where it ran, not where it runs.
    one.runs_on = [];
    expect(text(resultBarHTML(view({ data: one })))).toContain("Ran only on Staging");
  });

  it("offers the take in Más when the run on screen has one", () => {
    const d = casePage();
    d.case = { ...d.case, has_take: false };
    if (d.selected) d.selected = { ...d.selected, take_id: "tk1" };
    const titles = moreEntries(view({ data: d })).map((e) => ("title" in e ? e.title : "-"));
    expect(titles).toContain("Download the take");
  });

  it("draws the fail band icon from the sprite", () => {
    expect(casePageHTML(view(), 0)).toContain('<use href="#i-x"/>');
  });

  it("refuses to run on production a case not marked safe", () => {
    expect(runButtonHTML(view({ envId: "e2" }))).toContain("disabled");
    expect(runButtonHTML(view({ canWrite: false }))).toContain("disabled");
    expect(runButtonHTML(view({ running: true }))).toContain("Running…");
  });

  it("draws steps with checks, the failed box and a not-reached check", () => {
    const html = casePageHTML(view(), 1);
    expect(html).toContain("tp-st-on");
    expect(text(html)).toContain("Expected Signed in on 4242");
    expect(text(html)).toContain("Saw Login button shown");
    expect(text(html)).toContain("not reached");
    expect(text(html)).toContain("2.4 s of waiting cut");
    expect(html).toContain("tp-player");
    expect(text(html)).toContain("27 page errors");
  });

  it("writes where the case came from", () => {
    expect(text(originHTML(view()))).toBe(
      "From SHOP-3039 (TC-4)approved on 12/02recorded with the agent on 12/02",
    );
    const lib = casePage({ origin: null });
    expect(text(originHTML(view({ data: lib })))).toBe("recorded with the agent on 12/02");
  });

  it("moves a case to its own project when the URL names another", () => {
    expect(caseHome(casePage(), "p1")).toBeNull();
    expect(caseHome(casePage(), "p2")).toBe("p1");
    const loose = casePage();
    loose.case = { ...loose.case, project_id: "" };
    expect(caseHome(loose, "p1")).toBe("none");
    expect(caseHome(loose, "none")).toBeNull();
  });

  it("says when the case does not exist", () => {
    expect(text(notFoundHTML("p1", "EV-99"))).toContain("There is no case EV-99 in this project.");
  });
});

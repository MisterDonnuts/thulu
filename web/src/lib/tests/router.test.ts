import { describe, expect, it } from "vitest";

import { caseHash as evCaseHash, parseCaseHash as evParseCaseHash } from "../evidence-view";
import {
  caseHash,
  isLibraryKey,
  legacyRedirect,
  normalizeCaseRef,
  parseCaseHash,
  parseRoute,
  routeURL,
  TAB_ORDER,
  TAB_PARAMS,
  type TestsRoute,
} from "./router";

const at = (url: string) => {
  const u = new URL(url, "http://x");
  return { search: u.search, hash: u.hash };
};
const route = (url: string): TestsRoute => parseRoute(at(url));

describe("parseRoute", () => {
  it("reads the landing", () => {
    const r = route("/tests/");
    expect(r).toMatchObject({ project: "", tab: "summary", view: "", caseRef: "", runId: "" });
    expect([...r.params]).toEqual([]);
  });

  it("reads a project tab and keeps only the other params", () => {
    const r = route("/tests/?project=p1&tab=library&filter=failing&q=login");
    expect(r).toMatchObject({ project: "p1", tab: "library", view: "" });
    expect(r.params.toString()).toBe("filter=failing&q=login");
  });

  it("falls back to summary on an unknown tab", () => {
    expect(route("/tests/?project=p1&tab=nope").tab).toBe("summary");
  });

  it("reads a case page with and without a run", () => {
    expect(route("/tests/?project=p1#case-EV-14")).toMatchObject({
      view: "case",
      caseRef: "EV-14",
      runId: "",
    });
    expect(route("/tests/?project=none#case-EV-14/r9")).toMatchObject({
      project: "none",
      view: "case",
      caseRef: "EV-14",
      runId: "r9",
    });
  });

  it("reads the #caso- links of older investigation tasks as case pages", () => {
    expect(route("/tests/?project=p1#caso-EV-3/r1")).toMatchObject({
      view: "case",
      caseRef: "EV-3",
      runId: "r1",
    });
  });

  it("reads Nuevo caso, its recording and its params", () => {
    const r = route("/tests/?project=p1&from_task=t1&from_tc=tc1#new:rec%201");
    expect(r).toMatchObject({ view: "new", recordingId: "rec 1" });
    expect(r.params.get("from_task")).toBe("t1");
    expect(r.params.get("from_tc")).toBe("tc1");
    expect(route("/tests/?project=p1&feature=f1#new")).toMatchObject({
      view: "new",
      recordingId: "",
    });
    expect(route("/tests/?project=p1#nuevo").view).toBe("");
  });
});

describe("routeURL", () => {
  it("writes the landing and a project's summary without a tab", () => {
    expect(routeURL({ project: "" })).toBe("/tests/");
    expect(routeURL({ project: "p1" })).toBe("/tests/?project=p1");
    expect(routeURL({ project: "p1", tab: "summary", params: { q: "x" } })).toBe(
      "/tests/?project=p1",
    );
  });

  it("keeps each tab's own params, in a fixed order, and drops the rest", () => {
    expect(
      routeURL({
        project: "p1",
        tab: "runs",
        params: { environment_id: "e1", collection_id: "c1", q: "x", where: "staging" },
      }),
    ).toBe("/tests/?project=p1&tab=runs&where=staging&collection_id=c1&environment_id=e1");
    expect(routeURL({ project: "p1", tab: "library", params: { q: "", filter: "failing" } })).toBe(
      "/tests/?project=p1&tab=library&filter=failing",
    );
  });

  it("round-trips every tab with its params", () => {
    const values: Record<string, string> = {
      filter: "archived",
      q: "log in",
      open: "c1,c2",
      candidate: "k1",
      where: "production",
      collection_id: "c1",
      environment_id: "e1",
      env: "e2",
    };
    for (const tab of TAB_ORDER) {
      const params = Object.fromEntries(TAB_PARAMS[tab].map((k) => [k, values[k]]));
      const url = routeURL({ project: "p1", tab, params });
      const back = route(url);
      expect(back.tab).toBe(tab);
      expect(Object.fromEntries(back.params)).toEqual(params);
      expect(routeURL(back)).toBe(url);
    }
  });

  it("drops the other tab's params on a tab change", () => {
    const from = route("/tests/?project=p1&tab=library&q=login");
    expect(routeURL({ ...from, tab: "runs" })).toBe("/tests/?project=p1&tab=runs");
  });

  it("writes a case page without the tab, and escapes the key", () => {
    expect(
      routeURL({
        project: "p1",
        tab: "library",
        view: "case",
        caseRef: "EV-14",
        params: { q: "x" },
      }),
    ).toBe("/tests/?project=p1#case-EV-14");
    expect(routeURL({ project: "p1", view: "case", caseRef: "EV 1", runId: "r/2" })).toBe(
      "/tests/?project=p1#case-EV%201/r%2F2",
    );
  });

  it("writes Nuevo caso with only its own params", () => {
    expect(
      routeURL({ project: "p1", view: "new", params: { from_task: "t1", from_tc: "tc1", q: "x" } }),
    ).toBe("/tests/?project=p1&from_task=t1&from_tc=tc1#new");
    expect(routeURL({ project: "p1", view: "new", params: { feature: "f1" } })).toBe(
      "/tests/?project=p1&feature=f1#new",
    );
    expect(routeURL({ project: "p1", view: "new", recordingId: "r1" })).toBe(
      "/tests/?project=p1#new:r1",
    );
  });

  it("takes params as URLSearchParams too", () => {
    expect(
      routeURL({ project: "p1", tab: "envs", params: new URLSearchParams("env=e1&x=1") }),
    ).toBe("/tests/?project=p1&tab=envs&env=e1");
  });
});

describe("case hashes", () => {
  it("match the format of lib/evidence-view.ts", () => {
    for (const [key, run] of [
      ["EV-14", ""],
      ["EV 1", "r/2"],
      ["ñ", "x"],
    ]) {
      expect(caseHash(key, run)).toBe(evCaseHash(key, run));
      expect(parseCaseHash(caseHash(key, run))).toEqual(evParseCaseHash(evCaseHash(key, run)));
    }
    expect(parseCaseHash("#case-")).toBeNull();
    expect(parseCaseHash("#other")).toBeNull();
  });

  it("reads a hand-typed lower-case library key as the key, and leaves ids alone", () => {
    expect(parseCaseHash("#case-ev-2")).toEqual({ key: "EV-2", runId: "" });
    expect(parseCaseHash("#case-ev-2/r1")).toEqual({ key: "EV-2", runId: "r1" });
    expect(route("/tests/#case-ev-2").caseRef).toBe("EV-2");
    expect(legacyRedirect(at("/tests/#case-ev-2"))).toEqual({ caseRef: "EV-2", runId: "" });
    expect(normalizeCaseRef("9f3c2a1b0d4e5f60")).toBe("9f3c2a1b0d4e5f60");
    expect(normalizeCaseRef("D-3fa2")).toBe("D-3fa2");
    expect(isLibraryKey("EV-14")).toBe(true);
    expect(isLibraryKey("D-3fa2")).toBe(false);
  });
});

describe("legacyRedirect", () => {
  const go = (url: string) => legacyRedirect(at(url));

  it("leaves current URLs alone", () => {
    expect(go("/tests/")).toBeNull();
    expect(go("/tests/?project=p1&tab=runs&environment_id=e1")).toBeNull();
    expect(go("/tests/?project=p1#case-EV-1")).toBeNull();
    expect(go("/tests/?project=p1#new")).toBeNull();
  });

  it("maps the old cases tab onto the library", () => {
    expect(go("/tests/?tab=cases&project=p1")).toEqual({
      url: "/tests/?project=p1&tab=library",
    });
    expect(go("/tests/?tab=cases")).toEqual({ url: "/tests/" });
    expect(go("/tests/?project_id=p1&status=fail")).toEqual({
      url: "/tests/?project=p1&tab=library",
    });
    expect(go("/tests/?status=fail&tag=web")).toEqual({ url: "/tests/" });
  });

  it("maps the old runs tab", () => {
    expect(go("/tests/?tab=runs&environment_id=e1&project_id=p1")).toEqual({
      url: "/tests/?project=p1&tab=runs&environment_id=e1",
    });
    expect(go("/tests/?tab=runs&environment_id=e1")).toEqual({ envId: "e1", tab: "runs" });
    expect(go("/tests/?tab=runs")).toEqual({ url: "/tests/" });
  });

  it("maps the old tasks tab (from /qa/) onto the project's summary", () => {
    expect(go("/tests/?tab=tasks&project=p1&status=fail")).toEqual({ url: "/tests/?project=p1" });
    expect(go("/tests/?tab=tasks&board_id=b1")).toEqual({ url: "/tests/" });
  });

  it("sends an environment link to its project's Entornos tab through a lookup", () => {
    expect(go("/tests/?tab=environments&env=e1")).toEqual({ envId: "e1", tab: "envs" });
    expect(go("/tests/?tab=environments&project=p1")).toEqual({
      url: "/tests/?project=p1&tab=envs",
    });
  });

  it("asks for the project of a case link that has none", () => {
    expect(go("/tests/#case-EV-14/r1")).toEqual({ caseRef: "EV-14", runId: "r1" });
    expect(go("/tests/?tab=cases#case-EV-14")).toEqual({ caseRef: "EV-14", runId: "" });
    expect(go("/tests/?project_id=p1#case-EV-2")).toEqual({
      url: "/tests/?project=p1#case-EV-2",
    });
  });

  it("rewrites #caso- to #case-", () => {
    expect(go("/tests/?project=p1#caso-EV-3")).toEqual({ url: "/tests/?project=p1#case-EV-3" });
    expect(go("/tests/#caso-EV-3")).toEqual({ caseRef: "EV-3", runId: "" });
  });
});

import { describe, expect, it } from "vitest";

import { legendHTML, squareButtonsHTML, squareStripHTML, verdictTicksHTML } from "./squares";

describe("squareStripHTML", () => {
  it("names the strip and hides each square behind its tooltip", () => {
    const html = squareStripHTML(
      [
        { kind: "ok", tip: "today 03:00 · 34/34" },
        { kind: "bad", tip: "today 04:00 · 31/34 · EV-14 failed" },
      ],
      { label: "Smoke on Staging: last 2 runs" },
    );
    expect(html).toBe(
      '<span class="outcome-strip" role="img" aria-label="Smoke on Staging: last 2 runs">' +
        '<i class="outcome-cell outcome-cell-ok" title="today 03:00 · 34/34" aria-hidden="true"></i>' +
        '<i class="outcome-cell outcome-cell-danger" title="today 04:00 · 31/34 · EV-14 failed" aria-hidden="true"></i></span>',
    );
  });

  it("has a mini size, and a name from the tooltips when given none", () => {
    const html = squareStripHTML(
      [
        { kind: "warn", tip: "a" },
        { kind: "none", tip: "b" },
      ],
      {
        mini: true,
        label: "x",
      },
    );
    expect(html).toMatch(/^<span class="outcome-strip outcome-strip-sm"/);
    expect(
      squareStripHTML([
        { kind: "ok", tip: "a" },
        { kind: "ok", tip: "b" },
      ]),
    ).toContain('aria-label="a; b"');
  });

  it("never writes a kind it does not know into a class", () => {
    // @ts-expect-error not a kind
    expect(squareStripHTML([{ kind: "x y", tip: "a" }], { label: "l" })).toContain(
      "outcome-cell-muted",
    );
  });

  it("escapes tooltips and labels", () => {
    const html = squareStripHTML([{ kind: "ok", tip: '<b>"' }], { label: "<i>" });
    expect(html).toContain("&lt;b&gt;&quot;");
    expect(html).toContain('aria-label="&lt;i&gt;"');
  });
});

describe("squareButtonsHTML", () => {
  it("makes each square a button and presses the selected one", () => {
    const html = squareButtonsHTML(
      [
        { kind: "ok", tip: "Passed yesterday 03:00", id: "r1" },
        { kind: "bad", tip: "Failed today 03:00", id: "r2" },
      ],
      "r2",
    );
    expect(html).toMatch(
      /^<span class="outcome-strip outcome-strip-pick" role="group" aria-label="Latest runs">/,
    );
    expect(html).toContain(
      '<button type="button" class="outcome-cell outcome-cell-ok" aria-label="Passed yesterday 03:00" title="Passed yesterday 03:00" aria-pressed="false" data-tp-run="r1"></button>',
    );
    expect(html).toContain('aria-pressed="true" data-tp-run="r2"');
  });
});

describe("verdictTicksHTML", () => {
  it("draws one tick per result and reads them out in order", () => {
    const html = verdictTicksHTML(["pass", "blocked", "fail"]);
    expect(html).toBe(
      '<span class="outcome-strip outcome-strip-xs" role="img" aria-label="Latest results, newest on the right: Passes, Blocked, Fails" title="Latest results, newest on the right">' +
        '<i class="outcome-cell outcome-cell-ok" aria-hidden="true"></i><i class="outcome-cell outcome-cell-warn" aria-hidden="true"></i><i class="outcome-cell outcome-cell-danger" aria-hidden="true"></i></span>',
    );
  });
});

describe("legendHTML", () => {
  it("names each colour it shows", () => {
    const html = legendHTML(["ok", "bad", "warn", "none"]);
    expect(html).toContain("all passed");
    expect(html).toContain("something failed");
    expect(html).toContain("blocked or flaky");
    expect(html).toContain("only waived");
    expect(legendHTML(["ok"])).not.toContain("only waived");
  });
});

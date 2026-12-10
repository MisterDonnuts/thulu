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
      '<span class="tp-sqs" role="img" aria-label="Smoke on Staging: last 2 runs">' +
        '<i class="tp-sq tp-sq-ok" title="today 03:00 · 34/34" aria-hidden="true"></i>' +
        '<i class="tp-sq tp-sq-bad" title="today 04:00 · 31/34 · EV-14 failed" aria-hidden="true"></i></span>',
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
    expect(html).toMatch(/^<span class="tp-sqs tp-sqs-mini"/);
    expect(
      squareStripHTML([
        { kind: "ok", tip: "a" },
        { kind: "ok", tip: "b" },
      ]),
    ).toContain('aria-label="a; b"');
  });

  it("never writes a kind it does not know into a class", () => {
    // @ts-expect-error not a kind
    expect(squareStripHTML([{ kind: "x y", tip: "a" }], { label: "l" })).toContain("tp-sq-none");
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
      /^<span class="tp-sqs tp-sqs-buttons" role="group" aria-label="Latest runs">/,
    );
    expect(html).toContain(
      '<button type="button" class="tp-sq tp-sq-ok" data-tp-run="r1" aria-label="Passed yesterday 03:00" title="Passed yesterday 03:00" aria-pressed="false"></button>',
    );
    expect(html).toContain('class="tp-sq tp-sq-bad tp-sq-on" data-tp-run="r2"');
    expect(html).toContain('aria-pressed="true"');
  });
});

describe("verdictTicksHTML", () => {
  it("draws one tick per result and reads them out in order", () => {
    const html = verdictTicksHTML(["pass", "blocked", "fail"]);
    expect(html).toBe(
      '<span class="tp-vs" role="img" aria-label="Latest results, newest on the right: Passes, Blocked, Fails" title="Latest results, newest on the right">' +
        '<i class="tp-v tp-v-ok"></i><i class="tp-v tp-v-warn"></i><i class="tp-v tp-v-bad"></i></span>',
    );
  });
});

describe("legendHTML", () => {
  it("names each colour it shows", () => {
    const html = legendHTML(["ok", "bad", "warn", "none"]);
    expect(html).toContain('<i class="tp-sq tp-sq-ok" aria-hidden="true"></i>all passed');
    expect(html).toContain("something failed");
    expect(html).toContain("blocked or flaky");
    expect(html).toContain("only waived");
    expect(legendHTML(["ok"])).not.toContain("only waived");
  });
});

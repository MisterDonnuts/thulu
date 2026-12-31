import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import { browserFrameHTML, type BrowserFrameOptions } from "../lib/ui/browser-frame";
import { checkHTML } from "../lib/ui/check";
import { mascotButtonHTML, mascotHTML } from "../lib/ui/mascot";
import { metaLineHTML, type MetaOptions, type MetaPart } from "../lib/ui/meta";
import {
  outcomeMarkHTML,
  outcomePickHTML,
  outcomeStripHTML,
  type OutcomeMarkOptions,
} from "../lib/ui/outcome";
import { playerFrameHTML, type PlayerOptions } from "../lib/ui/player";
import {
  checkResultsHTML,
  runStepsHTML,
  runTrackHTML,
  type CheckResult,
  type RunStep,
  type RunStepsOptions,
  type RunTrackStep,
} from "../lib/ui/run-steps";
import { talkBoxHTML, type TalkBoxOptions } from "../lib/ui/talk-box";
import { thumbHTML, type ThumbOptions } from "../lib/ui/thumb";
import BrowserFrame from "./BrowserFrame.astro";
import Check from "./Check.astro";
import CheckResults from "./CheckResults.astro";
import Mascot from "./Mascot.astro";
import MetaLine from "./MetaLine.astro";
import OutcomeMark from "./OutcomeMark.astro";
import OutcomeStrip from "./OutcomeStrip.astro";
import { normalize } from "./parity-normalize";
import Player from "./Player.astro";
import RunSteps from "./RunSteps.astro";
import RunTrack from "./RunTrack.astro";
import TalkBox from "./TalkBox.astro";
import Thumb from "./Thumb.astro";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

type Astro = Parameters<AstroContainer["renderToString"]>[0];

async function same(
  component: Astro,
  props: Record<string, unknown>,
  html: string,
  slots: Record<string, string> = {},
) {
  const astro = await container.renderToString(component, { props, slots });
  expect(normalize(astro)).toBe(normalize(html));
}

function astroProps(o: object): Record<string, unknown> {
  const { cls, attrs, ...props } = o as { cls?: string; attrs?: object };
  return { ...props, class: cls, ...attrs };
}

describe("MetaLine.astro and metaLineHTML()", () => {
  const parts: MetaPart[] = [
    "Staging <a>",
    "",
    { text: "SHOP-1", href: "/tasks/?id=1", attrs: { "data-k": "1" } },
    { text: "abc123", mono: true },
  ];
  const looks: MetaOptions[] = [
    {},
    { tag: "span", oneLine: true },
    { tag: "div", inline: true, inherit: true, cls: "x", attrs: { "data-m": "" } },
  ];
  for (const o of looks)
    it(JSON.stringify(o), async () => {
      await same(MetaLine, { parts, ...astroProps(o) }, metaLineHTML(parts, o));
    });

  it("writes nothing when every part is empty", async () => {
    expect(metaLineHTML(["", null, false])).toBe("");
    await same(MetaLine, { parts: [""] }, "");
  });

  it("refuses a tag it does not know", () => {
    expect(() => metaLineHTML(["a"], { tag: "li" as "p" })).toThrow(/no tag/);
  });
});

describe("OutcomeMark.astro and outcomeMarkHTML()", () => {
  const cases: OutcomeMarkOptions[] = [
    { tone: "ok", icon: "check", label: "Passes" },
    { tone: "warn", glyph: "~", size: "lg", cls: "x" },
    { tone: "muted", icon: "minus", size: "sm", attrs: { "data-m": "" } },
  ];
  for (const o of cases)
    it(`${o.tone} ${o.size ?? "md"}`, async () => {
      await same(OutcomeMark, astroProps(o), outcomeMarkHTML(o));
    });

  it("refuses a mark with no sign, with two, or with an unknown tone", () => {
    expect(() => outcomeMarkHTML({ tone: "ok" })).toThrow(/an icon or a glyph/);
    expect(() => outcomeMarkHTML({ tone: "ok", icon: "check", glyph: "~" })).toThrow();
    expect(() => outcomeMarkHTML({ tone: "red" as "ok", icon: "x" })).toThrow(/no tone/);
  });
});

describe("OutcomeStrip.astro, outcomeStripHTML() and outcomePickHTML()", () => {
  it("draws a strip", async () => {
    const cells = [{ tone: "ok" as const, tip: "today <1>" }, { tone: "danger" as const }];
    for (const size of ["xs", "sm", "md"] as const) {
      const o = { label: "Last 2 runs", size, cls: "x", attrs: { "data-s": "1" } };
      await same(OutcomeStrip, { cells, ...astroProps(o) }, outcomeStripHTML(cells, o));
    }
  });

  it("draws one to choose from", async () => {
    const choices = [
      { tone: "ok" as const, label: "Monday", attrs: { "data-run": "1" } },
      { tone: "danger" as const, label: "Tuesday", selected: true },
    ];
    await same(
      OutcomeStrip,
      { choices, label: "Runs" },
      outcomePickHTML(choices, { label: "Runs" }),
    );
  });
});

describe("Thumb.astro and thumbHTML()", () => {
  const cases: ThumbOptions[] = [
    { src: "/a.png?x=1&y=2", label: "Capture 1", attrs: { "data-lightbox": "" } },
    { src: "/a.png", label: "Capture", href: "/a.png", title: "Capture", size: "sm", cls: "x" },
    { src: "/a.mp4", label: "Recording", video: true },
  ];
  for (const o of cases)
    it(o.href ? "a link" : o.video ? "a video" : "a button", async () => {
      await same(Thumb, astroProps(o), thumbHTML(o));
    });
});

describe("RunSteps.astro and runStepsHTML()", () => {
  const steps: RunStep[] = [
    { label: "Open the store <a>", lead: "1", time: "0:00", current: true },
    { label: "Add", leadIcon: "check", state: "bad" },
    { label: "Pay", lead: "3", state: "pending", attrs: { "data-step": 2 } },
    { label: "Wait", lead: "4", state: "doing" },
    { label: "Skip", lead: "5", state: "dropped", said: "removed" },
  ];
  const looks: RunStepsOptions[] = [
    {},
    { ruled: true, label: "Steps", cls: "x", attrs: { "data-l": "" } },
    { timed: true, size: "sm" },
  ];
  for (const o of looks)
    it(JSON.stringify(o), async () => {
      await same(RunSteps, { steps, ...astroProps(o) }, runStepsHTML(steps, o));
    });

  it("refuses a state and a size it does not know", () => {
    expect(() => runStepsHTML([{ label: "a", state: "x" as "bad" }])).toThrow(/no state/);
    expect(() => runStepsHTML([], { size: "xl" as "sm" })).toThrow(/no size/);
  });
});

describe("RunTrack.astro and runTrackHTML()", () => {
  const steps: RunTrackStep[] = [
    { label: "Open <a>", name: "Step 1: Open <a>", current: true, attrs: { "data-e": "s1" } },
    { label: "Add", state: "doing" },
    { label: "The total is $ 12", state: "ok", check: true },
    { label: "The mail arrives", state: "bad", check: true },
    { label: "Pay", state: "pending" },
  ];
  it("draws a bar per step and a mark per check", async () => {
    const o = { label: "Recorded steps", cls: "x", attrs: { "data-t": "" } };
    await same(RunTrack, { steps, ...astroProps(o) }, runTrackHTML(steps, o));
  });

  it("refuses a state it does not know", () => {
    expect(() => runTrackHTML([{ label: "a", state: "x" as "ok" }], { label: "t" })).toThrow(
      /no state/,
    );
  });
});

describe("BrowserFrame.astro and browserFrameHTML()", () => {
  const cases: BrowserFrameOptions[] = [
    { label: "The page", message: "Opening the browser" },
    {
      label: "The page",
      src: "/shot.png",
      url: "https://example.com/?a=1&b=2",
      hand: "agent",
      cls: "x",
      attrs: { "data-f": "" },
    },
  ];
  for (const o of cases)
    it(o.hand ?? "waiting", async () => {
      await same(BrowserFrame, astroProps(o), browserFrameHTML(o));
    });
});

describe("Mascot.astro and mascotHTML()", () => {
  it("draws the mark, open and shut", async () => {
    await same(Mascot, {}, mascotHTML());
    await same(Mascot, { shut: true, class: "x" }, mascotHTML({ shut: true, cls: "x" }));
  });

  it("draws a button with who helps at its corner", async () => {
    const o = { label: "Who tests", attrs: { "data-duo": "" } };
    await same(Mascot, astroProps(o), mascotButtonHTML(o));
  });
});

describe("TalkBox.astro and talkBoxHTML()", () => {
  it("draws a text to send", async () => {
    const o: TalkBoxOptions = {
      text: { id: "what", label: "What to test", value: "\n<b>", attrs: { maxlength: 9 } },
      send: { id: "go", label: "Start" },
      cls: "x",
      attrs: { "data-f": "" },
    };
    await same(TalkBox, astroProps(o), talkBoxHTML(o));
  });

  it("draws one line with what goes on, parts above and buttons around", async () => {
    const o: TalkBoxOptions = {
      field: { id: "say", label: "Ask for a change", who: "Tester", line: "Opens the cart" },
      send: { label: "Send", hidden: true, attrs: { "data-send": "" } },
      rowAttrs: { "data-row": "" },
    };
    const slots = { part: "<p>a</p>", lead: "<i>b</i>", trail: "<i>c</i>", float: "<i>d</i>" };
    await same(
      TalkBox,
      { field: o.field, send: o.send, rowAttrs: o.rowAttrs },
      talkBoxHTML({
        ...o,
        parts: [{ html: slots.part }],
        leadHTML: slots.lead,
        trailHTML: slots.trail,
        floatHTML: slots.float,
      }),
      slots,
    );
  });

  it("takes a text or a field", () => {
    expect(() => talkBoxHTML({ send: { label: "Send" } })).toThrow(/one of the two/);
  });
});

describe("CheckResults.astro and checkResultsHTML()", () => {
  it("draws the verdict of each check", async () => {
    const items: CheckResult[] = [
      {
        label: "The total <b> is $ 12",
        state: "ok",
        attrs: { "data-c": "1" },
        action: { label: "0:06", title: "Go", attrs: { "data-seek": 6 } },
      },
      {
        label: "The cart shows 2",
        state: "bad",
        compare: [
          { label: "Expected", text: "2" },
          { label: "Saw", text: "A long page. ".repeat(40) },
        ],
      },
      { label: "The mail arrives", state: "none", note: "not reached" },
    ];
    await same(CheckResults, { items, class: "x" }, checkResultsHTML(items, { cls: "x" }));
  });
});

describe("Player.astro and playerFrameHTML()", () => {
  it("draws the frame, its ticks and its caption", async () => {
    const o: PlayerOptions = {
      videoHTML: '<video src="/v"></video>',
      time: "0:00 / 0:48",
      ticks: [
        { at: 0, label: "Step 1", title: "Open <a>" },
        { at: 50, label: "Step 2", tone: "bad", attrs: { "data-t": 1 } },
        { at: 140, label: "Step 3", tone: "off" },
      ],
      caption: "Open the store",
      wide: true,
      playAttrs: { "data-play": "" },
      timeAttrs: { "data-time": "" },
      fillAttrs: { "data-fill": "" },
      captionAttrs: { "data-cap": "" },
      cls: "x",
      attrs: { "data-player": "" },
    };
    const { videoHTML, ...rest } = o;
    await same(Player, astroProps(rest), playerFrameHTML(o), { default: videoHTML });
  });
});

describe("Check.astro and checkHTML() with a hidden label", () => {
  it("keeps the name for a screen reader", async () => {
    const o = { label: "Pick SHOP-1", hideLabel: true, inputAttrs: { "data-pick": "1" } };
    await same(Check, o, checkHTML(o));
    expect(checkHTML(o)).toContain('class="check-body visually-hidden"');
  });

  it("refuses a card with no words", () => {
    expect(() => checkHTML({ label: "a", hideLabel: true, card: true })).toThrow(/bare box/);
  });
});

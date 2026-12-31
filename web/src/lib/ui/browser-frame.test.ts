// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  browserFrameHTML,
  browserParts,
  browserPicksHTML,
  placeOnBrowser,
  setBrowserHand,
} from "./browser-frame";

describe("the browser frame", () => {
  it("places a box of the page over its picture, whatever the size it shows at", () => {
    document.body.innerHTML = browserFrameHTML({ label: "The page", src: "/shot.png" });
    const at = browserParts(document.body);
    const page = { width: 400, height: 200 };
    placeOnBrowser(at.ring, { x: 100, y: 50, width: 40, height: 20 }, page);
    expect(at.ring.style.getPropertyValue("--at-x")).toBe("25.000%");
    expect(at.ring.style.getPropertyValue("--at-h")).toBe("10.000%");
    at.picks.innerHTML = browserPicksHTML(
      [{ label: "Option 1: Play", box: { x: 0, y: 0, width: 400, height: 200 } }],
      page,
    );
    expect(at.picks.querySelector("button")?.getAttribute("aria-label")).toBe("Option 1: Play");
    setBrowserHand(at.frame, "paused");
    expect(at.frame.dataset.hand).toBe("paused");
    setBrowserHand(at.frame, "none");
    expect(at.frame.dataset.hand).toBeUndefined();
    expect(() => {
      setBrowserHand(at.frame, "x" as "bad");
    }).toThrow(/no hand/);
  });
});

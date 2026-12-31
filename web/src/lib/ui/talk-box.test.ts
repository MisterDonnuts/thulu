// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { setTalkFilled, setTalkNow, talkBoxHTML } from "./talk-box";

describe("the talk box", () => {
  it("changes the line, and steps aside for the words", () => {
    document.body.innerHTML = talkBoxHTML({ field: { label: "Ask" }, send: { label: "Send" } });
    setTalkNow(document.body, { who: "Tester", line: "Opens the cart" });
    expect(document.body.querySelector(".talk-line")?.textContent).toBe("Opens the cart");
    expect(document.body.querySelector<HTMLElement>(".talk-who")?.hidden).toBe(false);
    setTalkFilled(document.body, true);
    expect(document.body.querySelector(".talk-field")?.hasAttribute("data-filled")).toBe(true);
  });
});

// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "src", "components", "Sidebar.astro"),
  "utf8",
);
const sheet = source.slice(
  source.indexOf("<style is:global>") + "<style is:global>".length,
  source.indexOf("</style>"),
);

beforeAll(() => {
  const style = document.createElement("style");
  style.textContent = sheet;
  document.head.appendChild(style);
});

afterEach(() => {
  document.body.innerHTML = "";
  delete document.documentElement.dataset.sidebar;
});

function rail() {
  document.body.innerHTML = `
    <aside class="app-sidebar"><div class="sb-scroll">
      <nav class="sb-nav sb-only-app"></nav>
      <section class="sb-section sb-only-app" data-section="boards">
        <div class="sb-section-head"></div><div id="sb-boards" class="sb-list"></div>
      </section>
      <section class="sb-section sb-section-chats sb-only-app" data-section="chats">
        <div class="sb-section-head"></div><div id="chat-rows" class="chat-rows"></div>
      </section>
    </div></aside>`;
  return {
    boards: document.querySelector('[data-section="boards"]'),
    chats: document.querySelector('[data-section="chats"]'),
  };
}

const css = (el, prop) => getComputedStyle(el).getPropertyValue(prop);

describe("Sidebar.astro, boards and chats in a short rail", () => {
  it("never shrinks the boards below their rows", () => {
    const { boards } = rail();
    expect(css(boards, "flex-shrink")).toBe("0");
  });

  it("lets the chats take the leftover height down to a floor", () => {
    const { chats } = rail();
    expect(css(chats, "flex-shrink")).toBe("1");
    expect(css(chats, "flex-grow")).toBe("1");
    expect(css(chats, "min-height")).toBe("176px");
  });

  it("drops the floor on the closed rail, where only the icon shows", () => {
    document.documentElement.dataset.sidebar = "closed";
    const { chats } = rail();
    expect(css(chats, "min-height")).toBe("0px");
  });
});

// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "src", "styles", "primitives", "comment.css"),
  "utf8",
);

function thread(typing) {
  document.body.innerHTML = `<article class="card comment comment-boxed">
    <div class="comment-body">root</div>
    <div class="comment-replies"><div data-thread-typing="r1">${typing}</div></div>
  </article>`;
  return document.querySelector(".comment-replies");
}

describe("a thread with no replies", () => {
  beforeEach(() => {
    document.head.innerHTML = `<style>${css}</style>`;
  });

  it("hides its replies box while nobody is answering", () => {
    expect(getComputedStyle(thread("")).display).toBe("none");
  });

  it("shows the agent answering it", () => {
    const line = `<div class="typing"><strong>dev</strong> is replying…</div>`;
    expect(getComputedStyle(thread(line)).display).not.toBe("none");
  });
});

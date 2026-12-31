import { describe, expect, it } from "vitest";

import {
  commentClasses,
  commentHTML,
  commentNoteHTML,
  commentRepliesHTML,
  typingHTML,
} from "./comment";

describe("commentHTML", () => {
  it("escapes who wrote it, where and when, and keeps the body's markup", () => {
    const html = commentHTML({
      author: "<b>dev</b>",
      where: "in <Review>",
      time: { iso: "2026-10-01T10:00:00Z", text: "10:00", title: "Oct 1" },
      bodyHTML: "<p>ok</p>",
      id: "comment-1",
    });
    expect(html).toBe(
      '<div id="comment-1" class="comment"><div class="comment-head"><div class="comment-by">' +
        '<span class="comment-author">&lt;b&gt;dev&lt;/b&gt;</span>' +
        '<span class="comment-where">in &lt;Review&gt;</span>' +
        '<time class="comment-time" datetime="2026-10-01T10:00:00Z" title="Oct 1">10:00</time>' +
        '</div></div><div class="comment-body"><p>ok</p></div></div>',
    );
  });

  it("is a named article that takes focus when boxed", () => {
    const html = commentHTML({ author: "a", bodyHTML: "x", boxed: true, label: "Thread of a" });
    expect(html).toMatch(
      /^<article class="card comment comment-boxed" tabindex="-1" aria-label="Thread of a">/,
    );
    expect(() => commentHTML({ author: "a", bodyHTML: "x", boxed: true })).toThrow(/needs a label/);
  });

  it("rings only a boxed comment that waits", () => {
    expect(commentClasses({ boxed: true, waiting: true })).toContain("card-waiting");
    expect(() => commentClasses({ waiting: true })).toThrow(/only a boxed comment/);
  });

  it("clips a long body and hangs the replies after the rest", () => {
    const html = commentHTML({
      author: "a",
      bodyHTML: "x",
      bodyId: "b1",
      clipped: true,
      afterHTML: "<i></i>",
      repliesHTML: "",
    });
    expect(html).toContain('<div id="b1" class="comment-body comment-body-clipped">x</div><i></i>');
    expect(html.endsWith(`${commentRepliesHTML("")}</div>`)).toBe(true);
  });
});

describe("the lines between comments", () => {
  it("notes what the system did", () => {
    expect(commentNoteHTML({ html: "Paused", timeHTML: "<time>1</time>" })).toBe(
      '<div class="comment-note" role="note"><span class="glyph" aria-hidden="true"><svg class="ico ico-sm" aria-hidden="true"><use href="#i-info"/></svg></span><div class="comment-note-text">Paused</div><time>1</time></div>',
    );
  });

  it("hides the dots of who is typing from a screen reader", () => {
    expect(typingHTML({ html: "<strong>dev</strong> is replying" })).toBe(
      '<div class="typing"><span><strong>dev</strong> is replying</span><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span></div>',
    );
  });
});

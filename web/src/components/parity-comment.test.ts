import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import { commentHTML, commentNoteHTML, typingHTML, type CommentOptions } from "../lib/ui/comment";
import Comment from "./Comment.astro";
import CommentNote from "./CommentNote.astro";
import { normalize } from "./parity-normalize";
import Typing from "./Typing.astro";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

describe("Comment.astro and commentHTML()", () => {
  const cases: Array<{ name: string; ts: CommentOptions }> = [
    { name: "who and what", ts: { author: "Ana", bodyHTML: "<p>ok</p>" } },
    {
      name: "a thread with every part",
      ts: {
        author: "dev",
        where: "in Review",
        time: { iso: "2026-10-01T10:00:00Z", text: "10:00", title: "Oct 1" },
        boxed: true,
        waiting: true,
        clipped: true,
        label: "Thread of dev",
        bodyId: "body-1",
        id: "comment-1",
        cls: "x",
        attrs: { "data-thread": "1" },
        avatarHTML: "<i></i>",
        tagsHTML: "<b></b>",
        menuHTML: "<u></u>",
        bodyHTML: "<p>ok</p>",
        afterHTML: "<hr>",
        repliesHTML: "<p>re</p>",
      },
    },
  ];
  for (const c of cases) {
    it(c.name, async () => {
      const {
        avatarHTML,
        tagsHTML,
        menuHTML,
        bodyHTML,
        afterHTML,
        repliesHTML,
        cls,
        attrs,
        ...props
      } = c.ts;
      const slots: Record<string, string> = { default: bodyHTML ?? "" };
      if (avatarHTML) slots.avatar = avatarHTML;
      if (tagsHTML) slots.tags = tagsHTML;
      if (menuHTML) slots.menu = menuHTML;
      if (afterHTML) slots.after = afterHTML;
      if (repliesHTML) slots.replies = repliesHTML;
      const astro = await container.renderToString(Comment, {
        props: { ...props, class: cls, ...attrs },
        slots,
      });
      expect(normalize(astro)).toBe(normalize(commentHTML(c.ts)));
    });
  }
});

describe("the lines between comments", () => {
  it("CommentNote.astro is commentNoteHTML()", async () => {
    const astro = await container.renderToString(CommentNote, {
      props: { icon: "clock", tone: "warn", id: "n1" },
      slots: { default: "Paused", time: "<time>1</time>" },
    });
    expect(normalize(astro)).toBe(
      normalize(
        commentNoteHTML({
          icon: "clock",
          tone: "warn",
          id: "n1",
          html: "Paused",
          timeHTML: "<time>1</time>",
        }),
      ),
    );
  });

  it("Typing.astro is typingHTML()", async () => {
    const astro = await container.renderToString(Typing, {
      props: { "data-x": "1" },
      slots: { avatar: "<i></i>", default: "dev is replying" },
    });
    expect(normalize(astro)).toBe(
      normalize(
        typingHTML({ avatarHTML: "<i></i>", html: "dev is replying", attrs: { "data-x": "1" } }),
      ),
    );
  });
});

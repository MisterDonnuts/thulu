import { describe, expect, it } from "vitest";

import { noteHTML, setNoteTone, type NoteSize, type NoteTag, type NoteTone } from "./note";

describe("noteHTML", () => {
  it("escapes text and keeps html as written", () => {
    expect(noteHTML({ text: "<b>" })).toBe('<p class="note">&lt;b&gt;</p>');
    expect(noteHTML({ html: '<a href="/x">x</a>', tag: "span", id: "n" })).toBe(
      '<span id="n" class="note"><a href="/x">x</a></span>',
    );
  });

  it("writes its size, tone, mono and strong looks", () => {
    expect(
      noteHTML({ text: "a", size: "xs", tone: "danger", mono: true, strong: true, cls: "x" }),
    ).toBe('<p class="note note-xs note-mono note-strong x" data-tone="danger">a</p>');
  });

  it("changes its tone in place", () => {
    const el = { dataset: {} } as HTMLElement;
    setNoteTone(el, "danger");
    expect(el.dataset.tone).toBe("danger");
    setNoteTone(el, "quiet");
    expect(el.dataset.tone).toBeUndefined();
  });

  it("leaves its links in its own colour", () => {
    expect(noteHTML({ html: '<a href="/x">x</a>', links: "inherit" })).toBe(
      '<p class="note note-links-inherit"><a href="/x">x</a></p>',
    );
    expect(noteHTML({ text: "a", links: "accent" })).toBe('<p class="note">a</p>');
  });

  it("refuses what it does not know", () => {
    expect(() => noteHTML({ size: "lg" as NoteSize })).toThrow("no size");
    expect(() => noteHTML({ tone: "blue" as NoteTone })).toThrow("no tone");
    expect(() => noteHTML({ tag: "section" as NoteTag })).toThrow("no tag");
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { setDraftOwner } from "./draft-owner";
import { bindDraft, readDraft } from "./drafts";
import { guardUnsaved } from "./leave-guard";

let page = new AbortController();
afterEach(() => {
  page.abort();
  page = new AbortController();
  sessionStorage.clear();
});

const leave = (target: EventTarget, name: string) => {
  const e = new Event(name, { cancelable: true });
  target.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("guardUnsaved", () => {
  it("stops a reload and a link only while something is unsaved", () => {
    let dirty = false;
    guardUnsaved(() => dirty, page.signal);
    expect(leave(window, "beforeunload")).toBe(false);
    expect(leave(document, "astro:before-preparation")).toBe(false);
    dirty = true;
    expect(leave(window, "beforeunload")).toBe(true);
    expect(leave(document, "astro:before-preparation")).toBe(true);
    page.abort();
    expect(leave(window, "beforeunload")).toBe(false);
  });
});

describe("bindDraft", () => {
  it("keeps the text of the thing that is open, and forgets an empty one", () => {
    document.cookie = "octopus_csrf=one";
    setDraftOwner("one", "u1/w1");
    const field = document.createElement("textarea");
    let open = "a";
    bindDraft(field, () => open, page.signal);
    const type = (text: string) => {
      field.value = text;
      field.dispatchEvent(new Event("input"));
    };
    type("hola");
    open = "b";
    type("chau");
    expect([readDraft("a"), readDraft("b")]).toEqual(["hola", "chau"]);
    type("  ");
    expect(readDraft("b")).toBe("");
  });
});

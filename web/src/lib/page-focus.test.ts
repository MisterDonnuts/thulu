// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { focusNewPage } from "./page-focus";

const el = (sel: string) => document.querySelector<HTMLElement>(sel) as HTMLElement;

beforeEach(() => {
  document.body.innerHTML =
    '<header role="banner"><button id="hdr">menu</button></header>' +
    '<aside id="sidebar"><a id="link" href="/projects/">Projects</a><input id="find" /></aside>' +
    '<main><h1>Projects</h1><button id="in-page">New</button></main>' +
    '<aside id="chat-drawer"><textarea id="composer"></textarea><a id="chat-link" href="/">x</a></aside>';
});

describe("focusNewPage", () => {
  it("goes from the link that was followed to the title of the page", () => {
    for (const from of ["#link", "#hdr"]) {
      el(from).focus();
      focusNewPage();
      expect(document.activeElement).toBe(el("h1"));
    }
  });

  it("takes the page itself when it has no title", () => {
    el("h1").remove();
    el("#link").focus();
    focusNewPage();
    expect(document.activeElement).toBe(el("main"));
  });

  it("passes over a title that can be edited", () => {
    el("h1").setAttribute("contenteditable", "plaintext-only");
    el("#link").focus();
    focusNewPage();
    expect(document.activeElement).toBe(el("main"));
  });

  it("leaves alone what is being used", () => {
    for (const used of ["#find", "#composer", "#chat-link", "#in-page"]) {
      el(used).focus();
      focusNewPage();
      expect(document.activeElement).toBe(el(used));
    }
  });

  it("leaves an open dialog alone", () => {
    document.body.insertAdjacentHTML("beforeend", '<div class="overlay open"></div>');
    focusNewPage();
    expect(document.activeElement).toBe(document.body);
  });
});

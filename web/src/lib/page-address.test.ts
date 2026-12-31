// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { deepLinkAgent, parseAgentLink } from "./agent-link";
import { pushURL, replaceURL } from "./page";
import { onAddressChange } from "./page-address";

let leave = new AbortController();
afterEach(() => leave.abort());

function on(url: string, type: "popstate" | "hashchange", fn: () => void) {
  leave = new AbortController();
  replaceURL(url);
  onAddressChange(type, fn, leave.signal);
}

describe("onAddressChange", () => {
  it("follows Back between two things of the same page", () => {
    const follow = vi.fn();
    on("/agents/?agent=first", "popstate", follow);
    pushURL("/agents/?agent=second");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(follow).toHaveBeenCalledTimes(1);
  });

  it("takes /agents and /agents/ as the same page", () => {
    const follow = vi.fn();
    on("/agents", "popstate", follow);
    pushURL("/agents/?agent=second");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(follow).toHaveBeenCalledTimes(1);
  });

  it("asks nothing when Back goes to another page: the leave guard already does", () => {
    const ask = vi.fn();
    on("/skills/?skill=deploy", "popstate", ask);
    replaceURL("/tasks/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks nothing when the router is bringing the same page for another thing", () => {
    const follow = vi.fn();
    on("/agents/", "popstate", follow);
    const back = { index: 7 };
    history.pushState(back, "", "/agents/?agent=first");
    window.dispatchEvent(new PopStateEvent("popstate", { state: back }));
    expect(follow).not.toHaveBeenCalled();
  });

  it("leaves the address of a project alone when Back returns to its #settings", () => {
    on("/agents/?agent=second", "popstate", () => {
      const target = deepLinkAgent(parseAgentLink(location.search, location.hash), ["first"]);
      if (target) replaceURL(`/agents/?agent=${target}#settings`);
    });
    replaceURL("/project/?id=p1#settings");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(location.pathname + location.search + location.hash).toBe("/project/?id=p1#settings");
  });

  it("does not read another page's hash as a tab of this one", () => {
    const select = vi.fn();
    on("/project/?id=p1#repo", "hashchange", select);
    replaceURL("/agents/?agent=first#settings");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(select).not.toHaveBeenCalled();
  });

  it("stops with the page", () => {
    const follow = vi.fn();
    on("/agents/", "popstate", follow);
    leave.abort();
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(follow).not.toHaveBeenCalled();
  });
});

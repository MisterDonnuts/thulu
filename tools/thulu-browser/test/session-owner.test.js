import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { chromiumMissing } from "./chromium.js";
import { call, connect, sessionIdOf, startServer, textOf } from "./live-helpers.js";

const noBrowser = await chromiumMissing();

// Every tool that takes a session_id, with arguments that would work for the owner.
const PATHS = [
  ["browser_navigate", { url: "about:blank" }],
  ["browser_get_state", {}],
  ["browser_get_text", {}],
  ["browser_screenshot", { inline: false }],
  ["browser_click", { selector: "body" }],
  ["browser_type", { selector: "body", text: "x" }],
  ["browser_select", { selector: "select", value: "a" }],
  ["browser_scroll", { direction: "down" }],
  ["browser_hover", { selector: "body" }],
  ["browser_press_key", { key: "Tab" }],
  ["browser_run_script", { code: "return 1" }],
  ["browser_wait", { ms: 1 }],
  ["browser_go_back", {}],
  ["browser_get_session_log", {}],
  ["browser_metrics", {}],
  ["browser_findings", {}],
  ["browser_export_script", {}],
  ["evidence_start", { title: "x" }],
  ["evidence_verify", { case: "c", expected: "e", observed: "e" }],
  ["evidence_note", { text: "x" }],
  ["evidence_drop_step", { index: 1 }],
  ["evidence_finish", {}],
  ["a11y_scan", {}],
];

describe("a session belongs to the key that opened it", { skip: noBrowser }, () => {
  let srv;
  let a;
  let b;
  let id;
  before(async () => {
    srv = await startServer({});
    a = await connect(srv.base, "oct_key_a");
    b = await connect(srv.base, "oct_key_b");
    id = sessionIdOf(await call(a, "browser_new_session", { viewport_width: 400, viewport_height: 300 }));
  });
  after(async () => {
    await a?.close();
    await b?.close();
    srv?.child.kill("SIGKILL");
  });

  test("another key gets 'not found' from every tool path, the same text as a missing session", async () => {
    const missing = await b.callTool({ name: "browser_get_text", arguments: { session_id: "00000000-0000-0000-0000-000000000000" } });
    const missingText = textOf(missing).replace("00000000-0000-0000-0000-000000000000", "<id>");
    for (const [name, args] of PATHS) {
      const r = await b.callTool({ name, arguments: { session_id: id, ...args } });
      assert.equal(r.isError, true, `${name} answered for another key`);
      assert.equal(textOf(r).replace(id, "<id>"), missingText, `${name} says something other than not found`);
    }
    const close = await b.callTool({ name: "browser_close_session", arguments: { session_id: id } });
    const closeMissing = await b.callTool({ name: "browser_close_session", arguments: { session_id: "00000000-0000-0000-0000-000000000001" } });
    assert.equal(textOf(close).replace(id, "<id>"), textOf(closeMissing).replace("00000000-0000-0000-0000-000000000001", "<id>"));
  });

  test("the owner still drives and closes it", async () => {
    assert.match(await call(a, "browser_get_text", { session_id: id }), /^$|.*/);
    await call(a, "browser_navigate", { session_id: id, url: "about:blank", wait_until: "load" });
    assert.match(await call(a, "browser_close_session", { session_id: id }), /closed/i);
  });
});

describe("a per-run server has one key", { skip: noBrowser }, () => {
  let srv;
  before(async () => { srv = await startServer({ MCP_REQUIRED_KEY: "oct_run" }); });
  after(() => srv?.child.kill("SIGKILL"));

  test("its sessions work as before across two MCP sessions of the same key", async () => {
    const one = await connect(srv.base, "oct_run");
    const two = await connect(srv.base, "oct_run");
    const id = sessionIdOf(await call(one, "browser_new_session", { viewport_width: 400, viewport_height: 300 }));
    await call(two, "browser_navigate", { session_id: id, url: "about:blank", wait_until: "load" });
    await call(two, "browser_close_session", { session_id: id });
    await one.close();
    await two.close();
  });
});

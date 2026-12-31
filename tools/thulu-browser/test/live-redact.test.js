import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { getBrowser, closeBrowser } from "../lib/browser.js";
import { installLiveRedaction, markSecretField } from "../lib/live-redact.js";
import { chromiumMissing } from "./chromium.js";
import { call, connect, sessionIdOf, startServer, startSite } from "./live-helpers.js";

const skip = await chromiumMissing();

describe("live redaction", { skip }, () => {
  let site;
  before(async () => { site = await startSite(); });
  after(async () => {
    await closeBrowser();
    site?.close();
  });

  test("after the first viewer the style blurs passwords and marked fields, and survives a navigation", async () => {
    const browser = await getBrowser();
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${site.origin}/settings`);
    await installLiveRedaction(page, [".private"]);
    await installLiveRedaction(page, [".private"]);
    const css = () => page.evaluate(() => [...document.querySelectorAll("#thulu-live-redact")].map((n) => n.textContent));
    let styles = await css();
    assert.equal(styles.length, 1, "idempotent");
    assert.match(styles[0], /input\[type=password\]/);
    assert.match(styles[0], /\[data-thulu-secret\]/);
    assert.match(styles[0], /\.private/);
    assert.equal(await page.$eval("#password", (el) => getComputedStyle(el).filter), "blur(10px)");
    await markSecretField(page.locator("#pw"));
    assert.equal(await page.$eval("#pw", (el) => getComputedStyle(el).filter), "blur(10px)");
    await page.goto(`${site.origin}/`);
    styles = await css();
    assert.equal(styles.length, 1, "the init script puts it back after a navigation");
    await context.close();
  });
});

describe("browser_type with a secret", { skip }, () => {
  let srv;
  let site;
  before(async () => {
    site = await startSite();
    srv = await startServer({});
  });
  after(() => {
    srv?.child.kill("SIGKILL");
    site?.close();
  });

  test("marks the field it types into, outside and inside a take", async () => {
    const c = await connect(srv.base, "oct_redact");
    const id = sessionIdOf(await call(c, "browser_new_session", { viewport_width: 600, viewport_height: 400 }));
    await call(c, "browser_navigate", { session_id: id, url: `${site.origin}/settings`, wait_until: "load" });
    await call(c, "browser_type", { session_id: id, selector: "#pw", text: "x-1", secret: "QA_TOKEN" });
    const marked = await call(c, "browser_run_script", { session_id: id,
      code: "return await page.evaluate(() => [document.querySelector('#pw').dataset.thuluSecret, getComputedStyle(document.querySelector('#pw')).filter])" });
    assert.match(marked, /"1"/);
    assert.match(marked, /blur\(10px\)/);
    await call(c, "evidence_start", { session_id: id, title: "t", base_url: site.origin });
    await call(c, "browser_type", { session_id: id, selector: "#email", text: "y-2", secret: "QA_EMAIL" });
    const inTake = await call(c, "browser_run_script", { session_id: id,
      code: "return await page.evaluate(() => document.querySelector('#email').dataset.thuluSecret)" });
    assert.match(inTake, /"1"/);
    await call(c, "evidence_finish", { session_id: id, discard: true });
    await call(c, "browser_close_session", { session_id: id });
    await c.close();
  });

  test("refuses a password typed as text unless it is marked made up", async () => {
    const c = await connect(srv.base, "oct_redact");
    const id = sessionIdOf(await call(c, "browser_new_session", { viewport_width: 600, viewport_height: 400 }));
    await call(c, "browser_navigate", { session_id: id, url: `${site.origin}/settings`, wait_until: "load" });
    await call(c, "evidence_start", { session_id: id, title: "t", base_url: site.origin });
    await assert.rejects(call(c, "browser_type", { session_id: id, selector: "#password", text: "real-one" }),
      /password field/);
    await call(c, "browser_type", { session_id: id, selector: "#password", text: "wrong-on-purpose", made_up: true });
    await call(c, "browser_type", { session_id: id, selector: "#pw", text: "not a password field" });
    const state = await call(c, "browser_get_state", { session_id: id });
    assert.doesNotMatch(state, /wrong-on-purpose/);
    assert.match(state, /id="password"[^\n]*value="•••"/);
    await call(c, "evidence_finish", { session_id: id, discard: true });
    await call(c, "browser_close_session", { session_id: id });
    await c.close();
  });
});

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { execFileSync } from "node:child_process";

import { chromiumMissing } from "./chromium.js";

async function missing() {
  const reason = await chromiumMissing();
  if (reason) return reason;
  try { execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-version"], { stdio: "ignore" }); } catch { return "ffmpeg is not installed"; }
  return false;
}
const skip = await missing();

const app = (v) => `<!doctype html><html lang="en"><title>Shop v${v}</title>
<body style="font:16px sans-serif;padding:32px">
  <h1>Checkout</h1>
  <label for="coupon">Coupon</label> <input id="coupon" placeholder="Code">
  <label>Password <input type="password" name="password"></label>
  <label>Day <input type="date" name="day" value="2026-09-01" oninput="document.querySelector('#picked').textContent = this.value"></label>
  <span id="picked"></span>
  <button id="btn-8f3a91c2d7" onclick="document.querySelector('#total').textContent = '${v === 2 ? "$90" : "$100"}'">Apply</button>
  <button aria-label="Close banner">×</button>
  <button data-testid="pay">Pay</button>
  <ul><li>One</li><li>One</li></ul>
  <a href="https://elsewhere.test/">Leave</a>
  <p>Total: <strong id="total">$100</strong></p>
</body></html>`;

function serve(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(s));
  });
}
const origin = (s) => `http://127.0.0.1:${s.address().port}`;

const daemon = { uploads: [], reports: [], comments: [], runs: [], keys: new Set() };
let v1, v2, api, mod, browser;

before(async () => {
  if (skip) return;
  v1 = await serve((_q, res) => { res.setHeader("content-type", "text/html"); res.end(app(1)); });
  v2 = await serve((_q, res) => { res.setHeader("content-type", "text/html"); res.end(app(2)); });
  api = await serve((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      daemon.keys.add(req.headers["x-api-key"]);
      const body = Buffer.concat(chunks);
      res.setHeader("content-type", "application/json");
      if (req.url.endsWith("/attachments")) {
        const head = body.subarray(0, 400).toString("latin1");
        const filename = /filename="([^"]+)"/.exec(head)[1];
        const type = /Content-Type: ([^\r\n]+)/i.exec(head)[1];
        const id = `att${daemon.uploads.length + 1}`;
        daemon.uploads.push({ id, filename, type, bytes: body.length, task: req.url.split("/")[2] });
        res.end(JSON.stringify({ id, filename }));
      } else if (req.url.endsWith("/test-cases")) {
        if (req.url.includes("task-down")) { res.statusCode = 503; return res.end("{}"); }
        res.end(JSON.stringify([{ id: "tc1", key: "TC-1", title: "Total without coupon", status: "pending", runs: [] }]));
      } else if (req.url.endsWith("/runs")) {
        daemon.runs.push({ url: req.url, ...JSON.parse(body.toString()) });
        res.end(JSON.stringify({ id: `run${daemon.runs.length}` }));
      } else if (req.url.endsWith("/reports")) {
        const r = { id: `rep${daemon.reports.length + 1}`, url: req.url, ...JSON.parse(body.toString()) };
        daemon.reports.push(r);
        res.statusCode = 201;
        res.end(JSON.stringify(r));
      } else if (req.url === "/evidence/tasks/task-1/flows") {
        res.end(JSON.stringify({ flows: [], library: { flows: { "apply-coupon": { params: ["code"], start: "/checkout",
          description: "Applies a coupon", steps: [{ kind: "fill", target: "#coupon", value: "{{code}}" },
            { kind: "click", target: "#btn-8f3a91c2d7" }] } } } }));
      } else if (req.url === "/evidence/recording") {
        res.statusCode = 404;
        res.end("{}");
      } else {
        daemon.comments.push({ url: req.url, body: body.toString() });
        res.statusCode = 404;
        res.end("{}");
      }
    });
  });
  process.env.OCTOPUS_API = origin(api);
  mod = {
    ...(await import("../evidence/tools.js")),
    ...(await import("../evidence/flows.js")),
    ...(await import("../evidence/selector.js")),
    ...(await import("../lib/octopus.js")),
    ...(await import("../lib/browser.js")),
  };
  browser = await mod.getBrowser();
});

after(async () => {
  if (skip) return;
  mod.clearEvidenceStores();
  await mod.closeBrowser();
  for (const s of [v1, v2, api]) s.close();
});

async function session() {
  const context = await browser.newContext({ viewport: { width: 900, height: 560 } });
  const page = await context.newPage();
  await page.goto(origin(v1));
  return { context, page, log: [], meta: { task_id: "task-1" } };
}

const textOf = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
const idIn = (r, key) => new RegExp(`${key}: (\\S+)`).exec(textOf(r))[1];

test("stable selectors prefer what survives a redesign, and match only their element", { skip }, async () => {
  const { context, page } = await session();
  const sel = (css) => page.$(css).then((h) => mod.stableSelector(page, h));
  assert.equal(await sel("[data-testid=pay]"), "[data-testid=\"pay\"]");
  assert.equal(await sel("#btn-8f3a91c2d7"), "role=button[name=\"Apply\"]");
  assert.equal(await sel("[aria-label='Close banner']"), "role=button[name=\"Close banner\"]");
  assert.equal(await sel("#coupon"), "role=textbox[name=\"Coupon\"]");
  const second = await sel("li:nth-child(2)");
  assert.equal(second, "li:nth-of-type(2)");
  assert.equal(await page.locator(second).count(), 1);
  assert.equal(await page.locator(second).evaluate((n) => n === document.querySelectorAll("li")[1]), true);
  await context.close();
});

test("selectors tell namesakes apart by their item, name web components by their own attributes, skip made-up ids", { skip }, async () => {
  const { context, page } = await session();
  const sel = (css) => page.$(css).then((h) => mod.stableSelector(page, h));
  await page.setContent(`<ul><li><h3>Thor Hammer</h3><button>Add to cart</button></li><li><h3>Claw Hammer</h3><button>Add to cart</button></li></ul>
    <x-tab tab="hand-tools">Hand tools</x-tab><x-tab tab="power-tools">Power tools</x-tab>
    <div id="mui-4821"><span>one</span><span>two</span></div>`);
  const claw = await sel("li:nth-of-type(2) button");
  assert.equal(claw, 'li:has-text("Claw Hammer"):has(button):not(:has(li:has-text("Claw Hammer"):has(button))) >> role=button[name="Add to cart"]');
  assert.equal(await page.locator(claw).count(), 1);
  assert.equal(await sel('x-tab[tab="power-tools"]'), 'x-tab[tab="power-tools"]');
  assert.ok(!(await sel("#mui-4821 span:nth-of-type(2)")).includes("mui-4821"), "a made-up id anchors nothing");
  await page.setContent('<div role="listbox"><a id="v-1-1">Ada Lovelace (microarchitecture)</a><a id="v-1-2">Ada Lovelace English mathematician</a></div>');
  assert.equal(await sel("#v-1-2"), 'text="Ada Lovelace English mathematician"', "a position in a list is not an id");
  await page.setContent("<div>Select Value</div><div><input></div><div><input></div>");
  assert.equal(await page.locator(await sel("div:nth-of-type(2) input")).count(), 1, "an input with no type attribute gets a selector");
  await page.setContent('<nav style="display:none"><x-item role="listitem">News</x-item></nav><nav><x-item role="listitem">Home</x-item><x-item role="listitem">News</x-item></nav>');
  const news = await sel("nav:nth-of-type(2) x-item:nth-of-type(2)");
  assert.equal(news, 'x-item:has-text("News") >> visible=true', "a hidden copy does not push it to a position");
  await page.evaluate(() => document.querySelector("nav").remove());
  assert.equal(await page.locator(news).count(), 1);
  await page.setContent(`<div class="grid"><div class="card"><div><h3>Thor Hammer</h3><span>In stock 12</span></div><button>Add to cart</button></div>
    <div class="card"><div><h3>Ice Axe</h3><span>In stock 3</span></div><button>Add to cart</button></div></div>`);
  const axe = await sel(".card:nth-of-type(2) button");
  assert.match(axe, /^div:has-text\("Ice Axe"\)/);
  assert.equal(await page.locator(axe).count(), 1);
  await context.close();
});

test("a shared flow plays inside a live take and stays one step that calls it", { skip }, async () => {
  const s = await session();
  const ev = mod.evidenceHandlers({ requireSession: () => s });
  const fl = mod.flowHandlers({ requireSession: () => s });
  const call = (h, name, args) => mod.callerKey.run("run-key", () => h[name]({ session_id: "s", ...args }));
  await call(ev, "evidence_start", { title: "Coupon · flow" });
  await mod.recordAction(s, "goto", { url: `${origin(v1)}/checkout`, label: "Open checkout" });
  assert.match(textOf(await call(fl, "evidence_flows", {})), /apply-coupon \(code\): Applies a coupon · starts on \/checkout/);
  await call(fl, "evidence_use_flow", { flow: "apply-coupon", params: { code: "SAVE10" } });
  assert.equal(await s.page.inputValue("#coupon"), "SAVE10");
  await mod.recordAction(s, "goto", { url: `${origin(v1)}/cart`, label: "Open the cart" });
  assert.match(textOf(await call(fl, "evidence_flows", {})), /no shared flow for this page/);
  await assert.rejects(call(fl, "evidence_use_flow", { flow: "apply-coupon", params: { code: "X" } }), /does not apply here/);
  const done = await call(ev, "evidence_finish", {});
  const take = JSON.parse(textOf(await ev.evidence_get_take({ take_id: idIn(done, "take_id") })));
  assert.deepEqual(take.steps.map((st) => st.kind), ["goto", "goto", "use", "goto"], "the opening, then what was filmed");
  assert.deepEqual(take.steps[2], { kind: "use", flow: "apply-coupon", params: { code: "SAVE10" } });
  await s.context.close();
});

test("a live take films the actions, keeps secrets out, and publishes to the task", { skip }, async () => {
  const s = await session();
  const h = mod.evidenceHandlers({ requireSession: () => s });
  const call = (name, args) => mod.callerKey.run("run-key", () => h[name]({ session_id: "s", ...args }));

  await call("evidence_start", { title: "Coupon · live" });
  await mod.recordAction(s, "goto", { url: `${origin(v1)}/checkout?x=1`, label: "Open checkout" });
  await mod.recordAction(s, "type", { selector: "#coupon", text: "SAVE10", label: "Type the coupon" });
  await mod.recordAction(s, "type", { selector: "[name=password]", text: "hunter2", secret: "password" });
  await mod.recordAction(s, "type", { selector: "[name=day]", text: "2026-09-26", label: "Pick the 26th" });
  await mod.recordAction(s, "click", { selector: "#btn-8f3a91c2d7", label: "Apply it" });
  assert.equal(await s.page.textContent("#picked"), "2026-09-26", "a date field gets its value whole, not key by key");
  const verdict = await call("evidence_verify", { case: "TC-1", expected: "$100", check: "text", target: "#total" });
  assert.match(textOf(verdict), /^PASS TC-1/);
  await call("evidence_verify", { case: "TC-1", expected: "Checkout", check: "text", target: "h1" });
  await call("evidence_verify", { case: "TC-1a", expected: "visible", check: "visible", target: "#total" });
  await call("evidence_note", { text: "No discount on v1", level: "issue" });
  await call("evidence_shot", { name: "total", title: "Total", spotlight: [{ target: "#total", note: "unchanged" }] });

  const done = await call("evidence_finish", {});
  assert.ok(done.content.some((c) => c.type === "image" && c.mimeType === "image/jpeg"), "contact sheet comes back inline");
  assert.equal(daemon.uploads.length, 0, "nothing reaches the task before publish");

  const take = JSON.parse(textOf(await call("evidence_get_take", { take_id: idIn(done, "take_id") })));
  assert.equal(take.base_url, origin(v1));
  assert.deepEqual(take.steps[0], { kind: "goto", url: "/", label: `Open ${origin(v1)}/` },
    "the page the take started on is written first, labelled as the live view shows it");
  assert.equal(take.steps[1].url, "/checkout?x=1", "same-origin navigation is stored as a path");
  assert.equal(take.steps[3].secret, "password");
  assert.doesNotMatch(JSON.stringify(take), /hunter2/);
  assert.doesNotMatch(JSON.stringify(s.log), /hunter2/);
  assert.equal(take.steps[5].target, "#btn-8f3a91c2d7", "a selector the agent gave is kept as given");

  const pub = await call("evidence_publish", { render_id: idIn(done, "render_id") });
  assert.match(textOf(pub), /Report posted to the Reports tab \(rep1\)\./);
  assert.match(textOf(pub), /Recorded runs: TC-1 pass/);
  assert.match(textOf(pub), /Not test cases on this task: TC-1a/);
  const kinds = daemon.uploads.map((u) => u.type).sort();
  assert.deepEqual(kinds, ["application/json", "image/png", "text/vtt", "video/mp4"]);
  assert.ok(daemon.uploads.every((u) => u.task === "task-1"));
  assert.deepEqual([...daemon.keys], ["run-key"], "the caller's key, and only it, reaches the daemon");
  assert.deepEqual(daemon.comments, [], "the evidence never lands in the comment thread");
  const [report] = daemon.reports;
  assert.equal(report.url, "/tasks/task-1/reports");
  assert.equal(report.kind, "evidence");
  assert.equal(report.title, "Coupon · live · pass");
  assert.match(report.body, /^`http:\/\/127\.0\.0\.1:\d+` · 900×560 · /, "the title is not repeated as a heading");
  assert.match(report.body, /!\[coupon-live\.mp4\]\(\/task-attachments\/att\d\)/);
  assert.match(report.body, /⚠️ No discount on v1/);
  assert.match(report.body, /Replay it: \[coupon-live\.take\.json\]/);
  const idOf = (type) => daemon.uploads.find((u) => u.type === type).id;
  assert.deepEqual(daemon.runs, [{
    url: "/tasks/task-1/test-cases/TC-1/runs",
    verdict: "pass",
    observed: "$100; Checkout",
    video_attachment_id: idOf("video/mp4"),
    take_attachment_id: idOf("application/json"),
    report_id: "rep1",
    capture_attachment_ids: [idOf("image/png")],
  }], "two verdicts of TC-1 make one run; TC-1a is not a case of the task");
  await s.context.close();
});

test("a take tells viewers it started before its first step, and opening that page again is the same step", { skip }, async () => {
  const s = await session();
  const h = mod.evidenceHandlers({ requireSession: () => s });
  const call = (name, args) => mod.callerKey.run("run-key", () => h[name]({ session_id: "reopen", ...args }));
  const { busFor } = await import("../lib/live-bus.js");
  const seen = [];
  const off = busFor("reopen").subscribe((event, data) => seen.push({ event, data }));

  await call("evidence_start", { title: "Reopen" });
  const started = seen.findIndex((e) => e.event === "take" && e.data.state === "started");
  const opening = seen.findIndex((e) => e.event === "step");
  assert.ok(started >= 0 && started < opening, "take started goes out before the opening step");
  assert.equal(seen[opening].data.index, 1);

  await mod.recordAction(s, "goto", { url: `${origin(v1)}/`, label: "Open the shop" });
  const relabel = seen.filter((e) => e.event === "step").at(-1);
  assert.deepEqual([relabel.data.index, relabel.data.label], [1, "Open the shop"], "the opening keeps its place");
  const starts = seen.filter((e) => e.event === "step_start" && e.data.kind === "goto");
  assert.equal(starts.at(-1).data.index, 1, "the step on camera is announced at the opening's index");
  await mod.recordAction(s, "click", { selector: "#btn-8f3a91c2d7", label: "Apply it" });

  const done = await call("evidence_finish", {});
  off();
  const take = JSON.parse(textOf(await call("evidence_get_take", { take_id: idIn(done, "take_id") })));
  assert.deepEqual(take.steps.map((st) => [st.kind, st.url ?? "", st.label]),
    [["goto", "/", "Open the shop"], ["click", "", "Apply it"]], "the page is opened once");
  await s.context.close();
});

test("a publish whose test case runs cannot be recorded still delivers, and says so", { skip }, async () => {
  const h = mod.evidenceHandlers({ requireSession: () => { throw new Error("no session needed"); } });
  const call = (name, args) => mod.callerKey.run("run-key", () => h[name](args));
  const r = await call("evidence_render", {
    take: { version: 1, title: "Down", base_url: origin(v1), viewport: { width: 800, height: 500 },
      steps: [{ kind: "goto", url: "/" }, { kind: "verify", case: "TC-1", expected: "$100", check: "text", target: "#total" }] },
    pace: 0.3,
    task_id: "task-down",
  });
  const reports = daemon.reports.length;
  const out = textOf(await call("evidence_publish", { render_id: idIn(r, "render_id") }));
  assert.equal(daemon.reports.length, reports + 1, "the report is posted before the runs are recorded");
  const { id } = daemon.reports.at(-1);
  assert.match(out, new RegExp(`Report posted to the Reports tab \\(${id}\\)`));
  assert.match(out, /Could not record the test case runs: .*HTTP 503/);
  assert.match(out, new RegExp(`task_test_case_run and report_id=${id}\\.`));
  assert.doesNotMatch(out, /Recorded runs/);
});

test("a take replays against two origins into one side-by-side video", { skip }, async () => {
  const h = mod.evidenceHandlers({ requireSession: () => { throw new Error("no session needed"); } });
  const r = await h.evidence_render({
    take: {
      version: 1, title: "Coupon · compare", base_url: origin(v1), viewport: { width: 800, height: 500 },
      steps: [
        { kind: "goto", url: "/", wait_for: "@total" },
        { kind: "use", flow: "apply" },
        { kind: "verify", case: "TC-1", expected: "$90", check: "text", target: "@total", timeout_ms: 300 },
        { kind: "beat", ms: 300 },
      ],
    },
    library: { targets: { total: "#total" }, flows: { apply: { steps: [{ kind: "click", target: "role=button[name=\"Apply\"]" }] } } },
    compare_base_url: origin(v2),
    pace: 0.3,
  });
  const out = textOf(r);
  assert.match(out, /compare · .* · 3 chapters/, "the unlabelled beat stays in the verify's chapter");
  assert.match(out, /FAIL \[Before\] TC-1: expected "\$90", observed "\$100"/);
  assert.match(out, /PASS \[After\] TC-1/);
  assert.ok(r.content.some((c) => c.type === "image"));
});

test("a replay refuses to repeat a take that changes data, and stays on its hosts", { skip }, async () => {
  const h = mod.evidenceHandlers({ requireSession: () => { throw new Error("unused"); } });
  const base = { version: 1, title: "guarded", base_url: origin(v1), viewport: { width: 800, height: 500 } };
  await assert.rejects(
    h.evidence_render({ take: { ...base, steps: [{ kind: "goto", url: "/" }, { kind: "click", target: "[data-testid=pay]", side_effect: true }] } }),
    /changes data/,
  );
  const r = await h.evidence_render({
    take: { ...base, steps: [{ kind: "goto", url: "/" }, { kind: "click", target: "text=Leave" }, { kind: "note", text: "never" }] },
    pace: 0.3,
  });
  assert.match(textOf(r), /STEP FAILED/);
  assert.match(textOf(r), /elsewhere\.test/);
  assert.doesNotMatch(textOf(r), /never/);
});

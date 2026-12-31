import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { after, before, test } from "node:test";

import { movedTo } from "../evidence/live.js";
import { chromiumMissing } from "./chromium.js";

async function missing() {
  const reason = await chromiumMissing();
  if (reason) return reason;
  try { execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-version"], { stdio: "ignore" }); } catch { return "ffmpeg is not installed"; }
  return false;
}
const skip = await missing();

const pages = {
  "/": '<!doctype html><title>Home</title><a id="go" href="/item/42">Open</a> <button id="stay">Stay</button> <a id="tok" href="/item/42#access_token=abc">Sign</a>',
  "/item/42": "<!doctype html><title>Item</title><h1>Item 42</h1>",
  "/late": '<!doctype html><title>Late</title><a id="late" href="/item/42" onclick="if (!window.ready) { window.ready = 1; return false; }">Open</a><button id="post" onclick="fetch(\'/save\', { method: \'POST\' })">Save</button><button id="grow" onclick="document.body.append(\'added \')">Add</button>',
  "/player": `<!doctype html><title>Player</title><app-mini><button id="play"><ion-icon name="play"></ion-icon></button>
    <button id="open"><ion-icon name="chevron-up"></ion-icon></button></app-mini><div id="big"></div>
    <script>let on = 0; const b = document.querySelector("app-mini button"), i = b.firstChild;
      open.onclick = () => { big.innerHTML = '<app-big><button id="play">Big</button></app-big>'; };
      b.onclick = () => { if (i.getAttribute("name") === "pause") { document.title = "paused"; i.setAttribute("name", "play"); return; }
        document.title = "loading"; setTimeout(() => i.setAttribute("name", "pause"), 1500); };</script>`,
  "/ask": '<!doctype html><title>Ask</title><button id="del" onclick="document.title = confirm(\'Delete it?\') ? \'deleted\' : \'kept\'">Delete</button><button id="name" onclick="document.title = \'hi \' + prompt(\'Name?\', \'x\')">Name</button>',
  "/retry": '<!doctype html><title>Retry</title><button id="again" onclick="document.title = \'again\'">Try again</button>',
  "/opener": `<!doctype html><title>Opener</title><body style="margin:0">
    <div id="panel" style="position:fixed;inset:0;opacity:0;z-index:0"><button id="speed" onclick="document.title = 'speed'">Speed</button></div>
    <main style="position:relative;z-index:1;background:#fff;height:100vh"><button id="show">Open</button><button id="peek">Peek</button><button id="save">Save</button></main>
    <script>let loaded = false;
      const opens = () => { panel.style.opacity = 1; panel.style.zIndex = 2; };
      show.onclick = () => { if (!loaded) { loaded = true; return; } opens(); };
      peek.onclick = () => { fetch("/next-track"); show.onclick(); };
      save.onclick = () => { fetch("/save", { method: "POST" }); if (!loaded) { loaded = true; return; } opens(); };</script>`,
  "/two": '<!doctype html><title>Two</title><button class="buy">Buy</button><button class="buy" id="real" onclick="document.title = \'bought\'">Buy now</button>',
};
let app, mod;

before(async () => {
  if (skip) return;
  app = await new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(pages[req.url.split("#")[0]] ?? "<!doctype html><title>Other</title>");
    }).listen(0, "127.0.0.1", () => resolve(s));
  });
  mod = { ...(await import("../evidence/render.js")), ...(await import("../evidence/schema.js")), ...(await import("../lib/browser.js")) };
});

after(async () => {
  if (skip) return;
  await mod.closeBrowser();
  app.close();
});

const take = (target, expect) => mod.parseTake({
  version: 1, title: "Arrive", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
  steps: [{ kind: "goto", url: "/" }, { kind: "click", target, expect_url: expect }],
});

test("where a click led is the path and hash on the same origin, or nothing", () => {
  assert.equal(movedTo("https://a.test/", "https://a.test/item/42?x=1"), "/item/42");
  assert.equal(movedTo("https://a.test/todo/", "https://a.test/todo/#/active"), "/todo/#/active");
  assert.equal(movedTo("https://a.test/p?q=1", "https://a.test/p?q=2"), null);
  assert.equal(movedTo("https://a.test/", "https://b.test/"), null);
  assert.equal(movedTo("https://a.test/login", "https://a.test/cb#access_token=secret"), "/cb");
});

test("a replayed click waits for the page it led to, with any id, and fails on that step when it never comes", { skip }, async () => {
  const ok = await mod.renderTake(take("#go", "/item/7"), { library: {}, pace: 0.2 });
  assert.deepEqual(ok.runs[0].failures, [], "an id segment differs from the recording and still matches");

  const stuck = await mod.renderTake(take("#stay", "/item/42"), { library: {}, pace: 0.2 });
  const [fail] = stuck.runs[0].failures;
  assert.equal(fail?.step, 1);
  assert.match(fail.error, /\/item\/42/);
});

test("a target that matches more than one element yields to the alternate recorded with it, and the notes say so", { skip }, async () => {
  const t = mod.parseTake({
    version: 1, title: "Heal", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
    steps: [{ kind: "goto", url: "/two" }, { kind: "click", target: ".buy", alt: ["#real"] },
      { kind: "verify", case: "bought", expected: "bought", check: "title" }],
  });
  const b = await mod.renderTake(t, { library: {}, pace: 0.2 });
  assert.deepEqual(b.runs[0].failures, []);
  assert.match(JSON.stringify(b.runs[0].notes), /#real/);
});

test("a click recorded on a pause icon waits for the player to show it, and is made with a note when it never does", { skip }, async () => {
  const run = async (shows, expected) => (await mod.renderTake(mod.parseTake({
    version: 1, title: "Player", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
    steps: [{ kind: "goto", url: "/player" }, { kind: "click", target: "app-mini #play", shows: "play" }, { kind: "click", target: "app-mini #play", shows },
      { kind: "verify", case: "title", expected, check: "title" }],
  }), { library: {}, pace: 0.2 })).runs[0];
  const ok = await run("pause", "paused");
  assert.equal(ok.verdicts[0].pass, true);
  assert.deepEqual(ok.notes, []);
  const never = await run("stop", "paused");
  assert.match(JSON.stringify(never.notes), /"stop/);
});

test("a recorded button is named inside its part of the app and by its drawing, and keeps the icon that turns", { skip }, async () => {
  const { chromium } = await import("playwright");
  const { stableSelectors } = await import("../evidence/selector.js");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${app.address().port}/player`);
    const of = async (sel) => stableSelectors(page, await page.$(sel), 3);
    assert.equal((await of("app-mini #play"))[0], "app-mini #play");
    const arrow = await of("#open");
    assert.ok(arrow.includes('app-mini button:has(ion-icon[name="chevron-up"])'), arrow.join(" , "));
    assert.ok(!(await of("app-mini #play")).some((s) => s.includes("ion-icon")), "an icon that turns names nothing");
  } finally {
    await browser.close();
  }
});

test("an alternate that reaches something else than the recorded target is not used", { skip }, async () => {
  const t = mod.parseTake({
    version: 1, title: "Heal", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
    steps: [{ kind: "goto", url: "/two" }, { kind: "click", target: ".buy", alt: ["#real"], who: "button|||Buy later" },
      { kind: "verify", case: "bought", expected: "bought", check: "title" }],
  });
  const b = await mod.renderTake(t, { library: {}, pace: 0.2 });
  assert.equal(b.runs[0].verdicts[0].pass, false, "the stand-in was another button");
  assert.doesNotMatch(JSON.stringify(b.runs[0].notes), /#real/);
});

test("a data hash on the page a click led to does not fail the arrival", { skip }, async () => {
  const t = mod.parseTake({
    version: 1, title: "Token", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
    steps: [{ kind: "goto", url: "/" }, { kind: "click", target: "#tok", expect_url: "/item/42" }],
  });
  const b = await mod.renderTake(t, { library: {}, pace: 0.2 });
  assert.deepEqual(b.runs[0].failures, []);
});

test("a recovery step is clicked when its target shows up and skipped, with a note, when it does not", { skip }, async () => {
  const run = async (url, expected) => (await mod.renderTake(mod.parseTake({
    version: 1, title: "Recover", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
    steps: [{ kind: "goto", url }, { kind: "click", target: "#again", recovers: true },
      { kind: "verify", case: "title", expected, check: "title" }],
  }), { library: {}, pace: 0.2 })).runs[0];
  const met = await run("/retry", "again");
  assert.deepEqual(met.failures, []);
  const gone = await run("/", "Home");
  assert.deepEqual(gone.failures, []);
  assert.match(JSON.stringify(gone.notes), /#again/);
});

const lateTake = (target) => mod.parseTake({
  version: 1, title: "Late", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
  steps: [{ kind: "goto", url: "/late" }, { kind: "click", target, expect_url: "/item/42" }],
});
const lateRun = async (target) => (await mod.renderTake(lateTake(target), { library: {}, pace: 0.2 })).runs[0];

test("a click the app let go by, with the page unchanged and nothing sent, is made once more", { skip }, async () => {
  const late = await lateRun("#late");
  assert.deepEqual(late.failures, []);
  assert.match(JSON.stringify(late.notes), /#late/);
});

test("a click that sent a write to the app is not made again", { skip }, async () => {
  const posted = await lateRun("#post");
  assert.equal(posted.failures[0]?.step, 1);
  assert.doesNotMatch(JSON.stringify(posted.notes), /#post/);
});

test("a click that changed the page is not made again", { skip }, async () => {
  const grew = await lateRun("#grow");
  assert.equal(grew.failures[0]?.step, 1);
  assert.doesNotMatch(JSON.stringify(grew.notes), /#grow/);
});

const openerRun = async (target) => (await mod.renderTake(mod.parseTake({
  version: 1, title: "Opener", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
  steps: [{ kind: "goto", url: "/opener" }, { kind: "click", target }, { kind: "click", target: "#speed" },
    { kind: "verify", case: "title", expected: "^speed$", check: "title" }],
}), { library: {}, pace: 0.2 })).runs[0];

test("a click that opened nothing is made again when the next step's target cannot take a click", { skip }, async () => {
  const run = await openerRun("#show");
  assert.deepEqual(run.failures, []);
  assert.match(JSON.stringify(run.notes), /#speed.*#show/);
});

test("a GET the app makes while it loads does not keep a click that opened nothing from being made again", { skip }, async () => {
  const run = await openerRun("#peek");
  assert.deepEqual(run.failures, []);
  assert.match(JSON.stringify(run.notes), /#speed.*#peek/);
});

test("a click that sent a write is not made again for the next step", { skip }, async () => {
  const run = await openerRun("#save");
  assert.equal(run.failures[0]?.step, 2);
  assert.doesNotMatch(JSON.stringify(run.notes), /#save/);
});

const askRun = async (step, expected) => (await mod.renderTake(mod.parseTake({
  version: 1, title: "Ask", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
  steps: [{ kind: "goto", url: "/ask" }, step, { kind: "verify", case: "title", expected, check: "title" }],
}), { library: {}, pace: 0.2 })).runs[0];

test("a dialog is dismissed when the step recorded it so, and the notes say what it said", { skip }, async () => {
  const kept = await askRun({ kind: "click", target: "#del", dialog: { accept: false } }, "^kept$");
  assert.deepEqual(kept.failures, []);
  assert.match(JSON.stringify(kept.notes), /Delete it\?/);
});

test("a dialog the step says nothing about is accepted, and a prompt gets the recorded text", { skip }, async () => {
  assert.deepEqual((await askRun({ kind: "click", target: "#del" }, "^deleted$")).failures, []);
  assert.deepEqual((await askRun({ kind: "click", target: "#name", dialog: { accept: true, text: "Ana" } }, "^hi Ana$")).failures, []);
});

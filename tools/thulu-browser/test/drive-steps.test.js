import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { chromium } from "playwright";

import { chromiumMissing } from "./chromium.js";
import { pageChange } from "../drive/core/change.js";
import { driveWeb as drive } from "../drive/web/drive.js";
import { currentAction, newLedger } from "../drive/core/ledger.js";
import { describe as describeEl } from "../drive/core/elements.js";
import { observe } from "../drive/web/observe.js";
import { labelledShot } from "../drive/web/shot.js";

const missing = await chromiumMissing();

const el = (o) => ({ id: "e1", role: "button", name: "", states: [], near: "", ...o });

describe("what an action changed", () => {
  it("names the control that turned and the text that is new", () => {
    const a = { url: "u", text: "Song Paused", elements: [el({ near: "Song", icon: "play" })] };
    const b = { url: "u", text: "Song Playing", elements: [el({ near: "Song", icon: "pause" })] };
    const line = pageChange(a, b);
    assert.match(line, /icon "play" is now "pause"/);
    assert.match(line, /"Paused" is now "Playing"/);
    assert.equal(pageChange(a, a), "");
    assert.equal(pageChange(a, { ...b, url: "other" }), "", "another address says it by itself");
  });
});

describe("one action at a time", () => {
  it("names the first open action, and a part without actions is one action", () => {
    const l = newLedger("", [{ do: "Play and pause", done_when: "paused", steps: ["press play", "press pause"] }, { do: "Leave" }]);
    assert.equal(currentAction(l).text, "press play");
    l[0].steps[0].done = true;
    assert.equal(currentAction(l).text, "press pause");
    l[0].steps[1].done = true;
    l[0].done = true;
    assert.equal(currentAction(l).text, "Leave");
  });
});

describe("pictures and actions on a page", { skip: missing }, () => {
  let browser;
  let page;
  before(async () => { browser = await chromium.launch(); });
  after(async () => { await browser?.close(); });

  const open = async (html) => {
    page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.route("http://app.test/**", (r) => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://app.test/");
  };
  const actions = {
    click: async (sel) => { await page.click(sel); },
    fill: async (sel, v) => { await page.fill(sel, v.text); },
    wait: async () => {},
  };
  const ICONS = `<meta charset="utf-8"><body><h1>Song</h1>
    <button id="a"><svg width="20" height="20"><path d="M2 2h16v16z"/></svg></button>
    <button id="b"><svg width="20" height="20"><path d="M2 2h9v9z"/></svg></button>
    <p id="out">nothing</p>
    <script>window.log=[];a.onclick=()=>{log.push("a");out.textContent="first done"};b.onclick=()=>{log.push("b");out.textContent="second done"}</script>`;

  function answers(seen) {
    return async (body) => {
      const log = await page.evaluate(() => window.log);
      seen.push(body);
      const now = body.state.do_now ?? "";
      const A = {};
      for (const k of Object.keys(body.questions)) {
        const made = k.startsWith("step:1.") ? log.includes("ab"[Number(k.split(".")[1]) - 1]) : log.length >= 2;
        if (/^(?:step|part):|^done$|^final_outcome$/.test(k)) A[k] = { noul: made ? 0.95 : 0.02 };
        else if (k === "last_ok") A[k] = { noul: 0.9 };
        else if (k === "action") A[k] = { choice: "click", probabilities: { click: 0.95 } };
        else if (k === "click_target") {
          const right = now.includes("first") ? "e1" : "e2";
          const id = body.assets ? right : "e1";
          A[k] = { choice: id, probabilities: { [id]: 0.9 } };
        } else A[k] = { choice: "none", probabilities: { none: 1 } };
      }
      return { answers: A };
    };
  }
  const goals = [{ do: "Press both", done_when: "second done", steps: ["press the first button", "press the second button"] }];
  const run = async (images, extra = {}) => {
    await open(ICONS);
    const seen = [];
    const events = [];
    const out = await drive({ page: () => page, actions, ask: answers(seen), settle: async () => {}, goal: "1) Press both",
      control: { stop: false }, ledger: newLedger("1) Press both", goals), maxSteps: 8, images, emit: (e) => events.push(e), ...extra });
    return { out, seen, events, log: await page.evaluate(() => window.log) };
  };

  it("asks again with a picture when two controls read the same, and never without the setting", async () => {
    const doubt = await run("doubt");
    assert.deepEqual(doubt.log, ["a", "b"]);
    assert.equal(doubt.out.result, "done");
    assert.ok(doubt.out.images > 0 && doubt.out.images < doubt.seen.length, "every question took a picture");
    assert.ok(doubt.events.some((e) => e.state === "decided" && e.pictured));

    const off = await run(undefined);
    assert.equal(off.out.images, 0);
    assert.ok(off.seen.every((b) => !b.assets));

    const always = await run("always");
    assert.deepEqual(always.log, ["a", "b"]);
    assert.ok(always.seen.every((b) => Object.keys(b.assets ?? {}).length === 1 && b.state.page.screenshot === Object.keys(b.assets)[0]));
  });

  it("makes no click once paused, not even the one being decided", async () => {
    const control = { stop: false };
    let asked = 0;
    const answer = answers([]);
    const { out, log } = await run(undefined, { control, ask: async (body) => {
      asked += 1;
      if (body.questions.click_target) control.stop = true;
      return answer(body);
    } });
    assert.ok(asked > 0);
    assert.deepEqual(log, []);
    assert.equal(out.result, "stopped");
  });

  it("leaves an action that never showed as made for the next round when nothing was sent to the site", async () => {
    await open(ICONS);
    const ledger = newLedger("1) Press", [{ do: "Press it", done_when: "third done", steps: ["press the third button"] }]);
    const ask = async (body) => ({ answers: Object.fromEntries(Object.keys(body.questions).map((k) => {
      if (k === "action") return [k, { choice: "click", probabilities: { click: 0.95 } }];
      if (k === "click_target") { const [id] = Object.keys(body.questions[k].criteria); return [k, { choice: id, probabilities: { [id]: 0.9 } }]; }
      return [k, /^(?:step|part):|^done$|^final_outcome$|^last_ok$/.test(k) ? { noul: 0.02 } : { choice: "none", probabilities: { none: 1 } }];
    })) });
    const out = await drive({ page: () => page, actions, ask, settle: async () => {}, goal: "1) Press", control: { stop: false }, ledger, maxSteps: 12, emit: () => {} });
    assert.equal(out.result, "stuck", out.reason);
    assert.ok(out.parts.every((p) => !p.unsure && p.steps.every((s) => !s.unsure)));
  });

  it("stops offering a button that failed the same action twice, and keeps it for another action", async () => {
    await open(ICONS);
    const offered = [];
    const ask = async (body) => {
      const A = {};
      const log = await page.evaluate(() => window.log);
      const made = log.includes("b");
      for (const k of Object.keys(body.questions)) {
        if (/^(?:step|part):|^done$|^final_outcome$/.test(k)) A[k] = { noul: made ? 0.95 : 0.02 };
        else if (k === "last_ok") A[k] = { noul: made ? 0.9 : 0.05 };
        else if (k === "action") A[k] = { choice: "click", probabilities: { click: 0.95 } };
        else if (k === "click_target") {
          const ids = Object.keys(body.questions[k].criteria);
          offered.push(ids);
          A[k] = { choice: ids[0], probabilities: { [ids[0]]: 0.9 } };
        } else A[k] = { choice: "none", probabilities: { none: 1 } };
      }
      return { answers: A };
    };
    const out = await drive({ page: () => page, actions, ask, settle: async () => {}, goal: "1) Press both", control: { stop: false },
      ledger: newLedger("1) Press", [{ do: "Press it", done_when: "second done", steps: ["press the second button"] }]), maxSteps: 6, emit: () => {} });
    assert.deepEqual(await page.evaluate(() => window.log), ["a", "a", "b"]);
    assert.equal(out.result, "done");
    assert.ok(offered[0].includes("e1") && !offered.at(-1).includes("e1"));
  });

  for (const step of ["press pause", "Apretá pausa en el mini reproductor, la barra de abajo"])
  it(`waits for a player that is loading before pausing it: ${step}`, async () => {
    await open(`<body><h1>Song</h1><button id="b"></button><script>window.log=[];let on=0;
      const draw=()=>{b.innerHTML='<svg width="20" height="20" class="lucide lucide-'+(on?"pause":"play")+'"><path d="M2 2h9v9z"/></svg>'};
      b.onclick=()=>{on^=1;log.push(on?"play":"pause");draw()};draw();setTimeout(()=>{on=1;draw()},1000)</script>`);
    const ask = async (body) => {
      const made = await page.evaluate(() => window.log.includes("pause"));
      const A = {};
      for (const k of Object.keys(body.questions)) {
        if (/^(?:step|part):|^done$|^final_outcome$/.test(k)) A[k] = { noul: made ? 0.95 : 0.02 };
        else if (k === "last_ok") A[k] = { noul: 0.9 };
        else if (k === "action") A[k] = { choice: "click", probabilities: { click: 0.95 } };
        else A[k] = { choice: "e1", probabilities: { e1: 0.95 } };
      }
      return { answers: A };
    };
    const goals = [{ do: "Pause the song", done_when: "it is paused", steps: [step] }];
    const out = await drive({ page: () => page, actions, ask, settle: async () => {}, goal: "1) Pause the song", control: { stop: false },
      ledger: newLedger("1) Pause the song", goals), maxSteps: 6, emit: () => {} });
    assert.deepEqual(await page.evaluate(() => window.log), ["pause"]);
    assert.equal(out.result, "done");
  });

  it("closes every action one fill did, typed by the field's label and not by quotes", async () => {
    await open(`<body><h1>Contact</h1><label>Contact name <input id="n"></label><label>Contact number <input id="p"></label>
      <button id="go" onclick="document.body.innerHTML='Thank you'">Register</button>`);
    const ask = async (body) => {
      const now = await page.evaluate(() => ({ n: window.n?.value, p: window.p?.value, sent: document.body.innerText.includes("Thank you") }));
      const filled = Boolean(now.sent || (now.n && now.p));
      const A = {};
      for (const k of Object.keys(body.questions)) {
        if (/^step:|^part:1$/.test(k)) A[k] = { noul: filled ? 0.95 : 0.02 };
        else if (/^part:|^done$|^final_outcome$/.test(k)) A[k] = { noul: now.sent ? 0.97 : 0.02 };
        else if (k === "last_ok") A[k] = { noul: 0.9 };
        else if (k === "action") A[k] = filled ? { choice: "click", probabilities: { click: 0.95 } } : { choice: "fill", probabilities: { fill: 0.95 } };
        else if (k === "click_target" || k === "commit_target") A[k] = { choice: "e3", probabilities: { e3: 0.95 } };
        else if (k.startsWith("bind:")) {
          const id = /Ana/.test(body.state.provided_values[k.slice(5)]) ? "e1" : "e2";
          A[k] = { choice: id, probabilities: { [id]: 0.95 } };
        } else A[k] = { choice: "none", probabilities: { none: 1 } };
      }
      return { answers: A };
    };
    const goals = [{ do: "Fill contact name Ana Lopez, contact number 012-3456789", done_when: "the form holds those values",
      steps: ["type 'Ana Lopez' into the contact name field", "type '012-3456789' into the contact number field"] }, { do: "Register", done_when: "Thank you" }];
    const goal = "1) Fill contact name Ana Lopez, contact number 012-3456789 2) Register";
    const out = await drive({ page: () => page, actions, ask, settle: async () => {}, goal, control: { stop: false }, ledger: newLedger(goal, goals), maxSteps: 5, emit: () => {} });
    assert.equal(out.result, "done", `${out.reason} ${JSON.stringify(out.steps)}`);
    assert.equal(out.steps.length, 2);
  });

  it("does not press a button that turned while the executor was answering", async () => {
    await open(`<body><h1>Song</h1><button id="b"></button><script>window.log=[];let on=1;
      const draw=()=>{b.innerHTML='<svg width="20" height="20" class="lucide lucide-'+(on?"pause":"play")+'"><path d="M2 2h9v9z"/></svg>'};
      window.turn=()=>{on^=1;draw()};b.onclick=()=>{log.push(on?"pause":"play");turn()};draw()</script>`);
    let asked = 0;
    const events = [];
    const ask = async (body) => {
      const made = await page.evaluate(() => window.log.includes("pause"));
      if (body.questions.click_target && ++asked === 1) await page.evaluate(() => { window.turn(); setTimeout(window.turn, 400); });
      const A = {};
      for (const k of Object.keys(body.questions)) {
        if (/^(?:step|part):|^done$|^final_outcome$/.test(k)) A[k] = { noul: made ? 0.95 : 0.02 };
        else if (k === "last_ok") A[k] = { noul: 0.9 };
        else if (k === "action") A[k] = { choice: "click", probabilities: { click: 0.95 } };
        else A[k] = { choice: "e1", probabilities: { e1: 0.95 } };
      }
      return { answers: A };
    };
    const goals = [{ do: "Pause the song", done_when: "it is paused", steps: ["press pause"] }];
    const out = await drive({ page: () => page, actions, ask, settle: async () => {}, goal: "1) Pause the song", control: { stop: false },
      ledger: newLedger("1) Pause the song", goals), maxSteps: 8, emit: (e) => events.push(e) });
    assert.deepEqual(await page.evaluate(() => window.log), ["pause"]);
    assert.ok(events.some((e) => e.policy === "changed"));
    assert.equal(out.result, "done");
  });

  it("scrolls, then asks the tester, when the executor says none of the buttons does it", async () => {
    const body = (tall) => `<body><h1>Song</h1><button onclick="log.push('wrong')">Like</button>${tall ? '<div style="height:2000px"></div>' : ""}
      <button onclick="log.push('right')">Play</button><script>window.log=[]</script>`;
    const go = async (tall) => {
      await open(body(tall));
      const ask = async (b) => {
        const made = await page.evaluate(() => window.log.includes("right"));
        const hinted = (b.state.coach_notes ?? []).length > 0 || await page.evaluate(() => scrollY > 0);
        const A = {};
        for (const k of Object.keys(b.questions)) {
          if (/^(?:step|part):|^done$|^final_outcome$/.test(k)) A[k] = { noul: made ? 0.95 : 0.02 };
          else if (k === "last_ok") A[k] = { noul: 0.9 };
          else if (k === "action") A[k] = { choice: "click", probabilities: { click: 0.9 } };
          else if (k === "click_target") A[k] = hinted ? { choice: "e2", probabilities: { e2: 0.8, none: 0.2 } } : { choice: "none", probabilities: { none: 0.6, e1: 0.4 } };
          else A[k] = { choice: "none", probabilities: { none: 1 } };
        }
        return { answers: A };
      };
      const asks = [];
      const out = await drive({ page: () => page, actions: { ...actions, scroll: async () => { await page.mouse.wheel(0, 3000); await page.waitForFunction(() => scrollY > 0); } }, ask,
        settle: async () => {}, goal: "1) Play the song", control: { stop: false }, pause: async (req) => { asks.push(req); return { hint: "it is the second button" }; },
        ledger: newLedger("1) Play the song", [{ do: "Play the song", done_when: "it plays", steps: ["press play"] }]), maxSteps: 8, emit: () => {} });
      return { out, asks, log: await page.evaluate(() => window.log) };
    };
    const tall = await go(true);
    assert.deepEqual([tall.log, tall.asks.length, tall.out.result], [["right"], 0, "done"]);
    const short = await go(false);
    assert.deepEqual([short.log, short.asks.length, short.out.result], [["right"], 1, "done"]);
  });

  it("names a button with no words by the action it makes", async () => {
    const labels = [];
    await run("always", { actions: { ...actions, click: async (sel, label) => { labels.push(label); await page.click(sel); } } });
    assert.deepEqual(labels, ["Press the first button", "Press the second button"]);
  });

  it("goes on with text when the picture is refused", async () => {
    let refused = 0;
    const seen = [];
    const answer = answers(seen);
    const { out, events } = await run("always", { ask: async (body) => {
      if (body.assets) { refused++; throw new Error("pictures are off"); }
      return answer(body);
    } });
    assert.equal(refused, 1, "a refused picture was sent again");
    assert.ok(events.some((e) => e.state === "no_images"));
    assert.ok(out.calls > 1);
  });

  it("covers password and secret fields in the picture and leaves the page as it was", async () => {
    await open(`<body style="margin:0;background:#fff"><input type="password" value="hunter2" style="position:absolute;left:100px;top:100px;width:200px;height:60px;border:0;background:#f00">`);
    await observe(page);
    const nodes = () => page.evaluate(() => document.querySelectorAll("*").length);
    const before = await nodes();
    const shot = await labelledShot(page);
    assert.equal(await nodes(), before, "the labels were drawn on the app");
    assert.ok(Math.max(shot.width, shot.height) <= 960);
    const rgb = await page.evaluate(async ({ data, x, y }) => {
      const img = new Image();
      img.src = `data:image/jpeg;base64,${data}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      return [...g.getImageData(x, y, 1, 1).data].slice(0, 3);
    }, { data: shot.data_base64, x: Math.round(200 * 0.96), y: Math.round(130 * 0.96) });
    for (const v of rgb) assert.ok(Math.abs(v - 0x77) < 12, `the field shows: ${rgb}`);
  });

  it("lists drawn controls with no text, with the icon they show and the bar they sit in", async () => {
    await open(`<body><svg width="0" height="0"><symbol id="pause"><path d="M0 0h9v9z"/></symbol></svg>
      <table><tr><td>Ana</td><td><span class="bin" title="Delete" style="cursor:pointer"><svg width="16" height="16"><path d="M0 0h9v9z"/></svg></span></td></tr></table>
      <footer style="position:fixed;bottom:0;left:0;right:0;height:60px">Now playing <button><svg width="20" height="20"><use href="#pause"/></svg></button></footer>`);
    const { elements } = await observe(page);
    const lines = elements.map((e) => describeEl(e));
    assert.ok(lines.some((l) => /Delete/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /showing the icon "pause"/.test(l) && /bar at the bottom/.test(l)), lines.join("\n"));
  });
});

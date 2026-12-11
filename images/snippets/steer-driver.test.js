"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const DRIVER = path.join(__dirname, "steer-driver.js");

const FAKE_CLI = `
const foldMs = Number(process.env.FOLD_MS);
const queuedField = process.env.QUEUED_FIELD !== "0";
let buf = "", pending = 0, timer = null;
const answer = () => {
  timer = null;
  pending = 0;
  const ev = { type: "result", subtype: "success", is_error: false, result: "ok" };
  if (queuedField) ev.queued_turn_count = 0;
  process.stdout.write(JSON.stringify(ev) + "\\n");
};
process.stdin.on("data", (c) => {
  buf += c;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.includes('"type":"user"')) continue;
    pending++;
    if (!timer) timer = setTimeout(answer, foldMs);
  }
});
process.stdin.on("end", () => {
  if (timer) { clearTimeout(timer); answer(); }
  process.exit(0);
});
`;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "steer-driver-"));
  const cli = path.join(dir, "fake-cli.js");
  fs.writeFileSync(cli, FAKE_CLI);
  const steer = path.join(dir, ".steer");
  fs.mkdirSync(steer);
  const queue = path.join(steer, "queue.jsonl");
  fs.writeFileSync(queue, "");
  return { dir, cli, queue };
}

function drive({ cli, queue }, env, { appendMs, limitMs }) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [DRIVER, "--queue", queue, "--grace-ms", "100", "--", process.execPath, cli],
      { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stdin.end("do the task");
    setTimeout(() => {
      const line = JSON.stringify({ id: "m1", kind: "comment", text: "one more thing" }) + "\n";
      fs.appendFileSync(queue, line);
    }, appendMs);
    const limit = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ code: "hung", out });
    }, limitMs);
    child.on("close", (code) => {
      clearTimeout(limit);
      resolve({ code, out });
    });
  });
}

test("a message folded into the running turn still lets the run end", async () => {
  const r = await drive(setup(), { FOLD_MS: "1500" }, { appendMs: 200, limitMs: 8000 });
  assert.equal(r.code, 0, "driver hung waiting for a second result");
  assert.match(r.out, /one more thing/);
  assert.equal((r.out.match(/"type":"result"/g) || []).length, 1);
});

test("a message after the first answer gets its own turn before the run ends", async () => {
  const r = await drive(setup(), { FOLD_MS: "50" }, { appendMs: 0, limitMs: 8000 });
  assert.equal(r.code, 0);
  assert.equal((r.out.match(/"type":"result"/g) || []).length, 2);
});

test("without queued_turn_count the driver counts one result per message", async () => {
  const r = await drive(
    setup(),
    { FOLD_MS: "50", QUEUED_FIELD: "0" },
    { appendMs: 0, limitMs: 8000 },
  );
  assert.equal(r.code, 0);
  assert.equal((r.out.match(/"type":"result"/g) || []).length, 2);
});

const LINGERING_CLI = `
const subtype = process.env.RESULT_SUBTYPE;
const bg = JSON.parse(process.env.BG_TASKS || "[]");
let answered = false;
const out = (ev) => process.stdout.write(JSON.stringify(ev) + "\\n");
process.stdin.on("data", (c) => {
  if (answered || !String(c).includes('"type":"user"')) return;
  answered = true;
  if (bg.length) {
    out({ type: "system", subtype: "background_tasks_changed",
      tasks: bg.map((t, i) => ({ task_id: "t" + i, task_type: t, description: t })) });
  }
  const ev = { type: "result", subtype, is_error: subtype !== "success", queued_turn_count: 0 };
  if (subtype === "error_max_turns") ev.terminal_reason = "max_turns";
  out(ev);
  setInterval(() => {
    out({ type: "keep_alive" });
    if (process.env.CHATTY === "1") out({ type: "system", subtype: "task_progress" });
  }, 50);
});
process.stdin.on("end", () => {});
// Stays up past every test limit, then leaves on its own so no test leaves it behind.
setTimeout(() => process.exit(0), 2500);
`;

function driveLingering(subtype, limitMs, env = {}) {
  const { dir, queue } = setup();
  const cli = path.join(dir, "lingering-cli.js");
  fs.writeFileSync(cli, LINGERING_CLI);
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        DRIVER,
        "--queue",
        queue,
        "--grace-ms",
        "50",
        "--spent-ms",
        "200",
        "--idle-ms",
        "300",
        "--",
        process.execPath,
        cli,
      ],
      { env: { ...process.env, RESULT_SUBTYPE: subtype, ...env }, stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stdin.end("do the task");
    const limit = setTimeout(() => {
      child.kill("SIGKILL");
      resolve("hung");
    }, limitMs);
    child.on("close", (code) => {
      clearTimeout(limit);
      resolve(code);
    });
  });
}

test("a session out of turns is stopped when its background work keeps claude up", async () => {
  assert.equal(await driveLingering("error_max_turns", 2000, { BG_TASKS: '["local_agent"]' }), 1);
});

test("a finished turn waiting only on a background shell is stopped once it goes quiet", async () => {
  assert.equal(await driveLingering("success", 2000, { BG_TASKS: '["local_bash"]' }), 0);
});

test("a finished turn with no background list is stopped once it goes quiet", async () => {
  assert.equal(await driveLingering("success", 2000), 0);
});

test("a finished turn waiting on a subagent is left running", async () => {
  assert.equal(
    await driveLingering("success", 1500, { BG_TASKS: '["local_bash", "local_agent"]' }),
    "hung",
  );
});

test("a finished turn whose session still writes is left running", async () => {
  assert.equal(
    await driveLingering("success", 1500, { BG_TASKS: '["local_bash"]', CHATTY: "1" }),
    "hung",
  );
});

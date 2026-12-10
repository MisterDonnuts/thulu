#!/usr/bin/env node
// Queue lines are written by the daemon (internal/task.steerPayload).
// Closing stdin seals the queue, so the daemon's later appends fail and it resumes the stage
// instead of reporting delivery to a run that stopped listening.

"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

function parseArgs(argv) {
  const out = {
    queue: path.join(process.env.OCTOPUS_ROOT || "/workspace", ".steer", "queue.jsonl"),
    graceMs: 1500,
    spentMs: 30000,
    idleMs: 15 * 60 * 1000,
    echoInitial: false,
    echoFile: "",
    cmd: [],
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--queue") out.queue = argv[++i];
    else if (a === "--grace-ms") out.graceMs = parseInt(argv[++i], 10) || 0;
    else if (a === "--spent-ms") out.spentMs = parseInt(argv[++i], 10) || 0;
    else if (a === "--idle-ms") out.idleMs = parseInt(argv[++i], 10) || 0;
    else if (a === "--echo-initial") out.echoInitial = true;
    else if (a === "--echo-initial-file") out.echoFile = argv[++i];
    else if (a === "--") {
      out.cmd = argv.slice(i + 1);
      break;
    }
  }
  return out;
}

function readStdin() {
  return new Promise((resolve) => {
    let buf = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (buf += c));
    process.stdin.on("end", () => resolve(buf));
    process.stdin.on("error", () => resolve(buf));
  });
}

const userMessage = (text) =>
  JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n";

// The CLI does not replay injected user messages on its stream; echo them for the live view.
// engine_session_guard skips lines with octopus_injected.
const echoLine = (text, author) =>
  JSON.stringify({
    type: "user",
    octopus_injected: true,
    author: author || "user",
    message: { role: "user", content: [{ type: "text", text }] },
  }) + "\n";

const interruptLine = (id) =>
  JSON.stringify({
    type: "control_request",
    request_id: "octopus-" + id,
    request: { subtype: "interrupt" },
  }) + "\n";

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Same lock dir as the daemon's append (internal/api/dockerlauncher.go, steerAppendScript). A stale
// lock is ignored after 5 s so the run can end.
function withQueueLock(queue, fn) {
  const lock = path.join(path.dirname(queue), "lock");
  const deadline = Date.now() + 5000;
  let held = false;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      held = true;
      break;
    } catch (err) {
      if (err.code !== "EEXIST" || Date.now() > deadline) break;
      sleepSync(25);
    }
  }
  try {
    fn();
  } finally {
    if (held) {
      try {
        fs.rmdirSync(lock);
      } catch {
        /* already gone */
      }
    }
  }
}

const closedMarker = (queue) => path.join(path.dirname(queue), "closed");

function sealQueue(queue) {
  withQueueLock(queue, () => {
    try {
      fs.writeFileSync(closedMarker(queue), "");
    } catch {
      /* no queue dir: nothing could append either */
    }
  });
}

// A fallback run in the same container starts a second driver; the first one's seal must not lock
// the daemon out.
function unsealQueue(queue) {
  withQueueLock(queue, () => {
    try {
      fs.unlinkSync(closedMarker(queue));
    } catch {
      /* was not sealed */
    }
  });
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.cmd.length === 0) {
    process.stderr.write('{"type":"error","error":"steer-driver: no command given"}\n');
    process.exit(3);
  }
  unsealQueue(opts.queue);
  const prompt = await readStdin();

  const child = spawn(opts.cmd[0], opts.cmd.slice(1), {
    stdio: ["pipe", "pipe", "inherit"],
  });

  let inFlight = 0;
  let closing = null;
  let stdinOpen = true;

  const send = (line) => {
    if (!stdinOpen) return false;
    try {
      child.stdin.write(line);
      return true;
    } catch {
      stdinOpen = false;
      return false;
    }
  };

  const closeStdin = () => {
    if (!stdinOpen) return;
    sealQueue(opts.queue);
    // Appends that landed before the seal belong to this session: stay open until they are
    // answered.
    drainQueue();
    if (inFlight > 0) return;
    stdinOpen = false;
    try {
      child.stdin.end();
    } catch {
      /* the child is already gone */
    }
  };

  const cancelClose = () => {
    if (closing) {
      clearTimeout(closing);
      closing = null;
    }
  };

  // claude does not exit while a command it started in the background is still alive: it waits
  // for background shells whatever CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS says, and a dev server
  // never ends. engine-pipe ends what the driver's stop leaves in the process group, and the run
  // exits with the code claude would have given for its last result, so the work it finished
  // counts as finished.
  let stoppedBy = "";
  let lastResultError = false;
  const stopClaude = (reason) => {
    if (stoppedBy) return;
    stoppedBy = reason;
    process.stderr.write(
      JSON.stringify({ type: "octopus.steer", event: "stopped", reason, background: pendingBg }) +
        "\n",
    );
    try {
      child.kill("SIGTERM");
    } catch {
      /* the child is already gone */
    }
  };

  // A session that ran out of turns cannot take another one. On 2026-12-06 an Evidence run hit its
  // 160 turns with an ng serve still up and sat there for two hours. Past spentMs it is stopped.
  let spent = null;
  const stopSpent = () => {
    if (spent) return;
    spent = setTimeout(() => stopClaude("max_turns"), opts.graceMs + opts.spentMs);
  };

  // After an ordinary turn end claude may be waiting for a subagent, which reports back and lets
  // the agent go on, or for a background shell, which may never end. The CLI lists what is still
  // running in each background_tasks_changed event: while a subagent (or anything that is not a
  // shell) is on it, the run is left alone. With only shells left, a run that writes nothing for
  // idleMs is stopped. keep_alive does not count: claude writes one about every 30 s while it
  // waits. A shell that ends wakes the agent for another turn, which writes; 15 minutes covers a
  // subagent's longest single command (10 minutes) with margin.
  let pendingBg = [];
  let turnEnded = false;
  let idle = null;
  const cancelIdle = () => {
    if (idle) {
      clearTimeout(idle);
      idle = null;
    }
  };
  const armIdle = () => {
    cancelIdle();
    if (!turnEnded || inFlight > 0 || spent || opts.idleMs <= 0) return;
    if (pendingBg.some((t) => t !== "local_bash")) return;
    idle = setTimeout(() => stopClaude("idle_after_turn"), opts.idleMs);
  };

  const maybeClose = () => {
    if (inFlight > 0 || !stdinOpen) return;
    cancelClose();
    closing = setTimeout(closeStdin, opts.graceMs);
  };

  let tail = "";
  child.stdout.on("data", (chunk) => {
    process.stdout.write(chunk);
    tail += chunk.toString("utf8");
    let nl;
    while ((nl = tail.indexOf("\n")) >= 0) {
      const line = tail.slice(0, nl).trim();
      tail = tail.slice(nl + 1);
      if (!line.startsWith("{")) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      // An interrupted turn still emits one result (error_during_execution). A message that lands
      // mid-turn is folded into that turn, so one result can answer several: queued_turn_count
      // says how many turns the CLI still owes. Counting one per message would never reach 0.
      if (ev.type === "system" && ev.subtype === "background_tasks_changed") {
        pendingBg = Array.isArray(ev.tasks) ? ev.tasks.map((t) => (t && t.task_type) || "") : [];
      }
      if (ev.type === "result") {
        inFlight = Number.isInteger(ev.queued_turn_count)
          ? ev.queued_turn_count
          : Math.max(0, inFlight - 1);
        lastResultError = ev.is_error === true;
        if (ev.subtype === "error_max_turns" || ev.terminal_reason === "max_turns") {
          inFlight = 0;
          stopSpent();
        }
        turnEnded = inFlight === 0;
        maybeClose();
      }
      if (ev.type !== "keep_alive" && turnEnded) armIdle();
    }
  });

  let offset = 0;
  let pending = "";
  const drainQueue = () => {
    let size;
    try {
      size = fs.statSync(opts.queue).size;
    } catch {
      return;
    }
    if (size < offset) offset = 0;
    if (size === offset) return;
    let fd;
    try {
      fd = fs.openSync(opts.queue, "r");
    } catch {
      return;
    }
    const buf = Buffer.alloc(size - offset);
    const n = fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    offset += n;
    pending += buf.slice(0, n).toString("utf8");
    let nl;
    while ((nl = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, nl).trim();
      pending = pending.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const text = (msg.text || "").trim();
      if (!text) continue;
      cancelClose();
      if (msg.interrupt) send(interruptLine(msg.id || String(Date.now())));
      process.stdout.write(echoLine(text, msg.author));
      if (send(userMessage(text))) {
        inFlight++;
        turnEnded = false;
        cancelIdle();
      }
    }
  };
  const poll = setInterval(drainQueue, 400);

  if (prompt.trim()) {
    if (opts.echoFile) {
      let text = "";
      try {
        text = fs.readFileSync(opts.echoFile, "utf8").trim();
      } catch {
        /* nothing to echo */
      }
      if (text) process.stdout.write(echoLine(text));
    } else if (opts.echoInitial) process.stdout.write(echoLine(prompt.trim()));
    inFlight++;
    send(userMessage(prompt));
  } else {
    maybeClose();
  }

  child.on("close", (code, signal) => {
    clearInterval(poll);
    cancelClose();
    cancelIdle();
    if (spent) clearTimeout(spent);
    sealQueue(opts.queue);
    if (stoppedBy) process.exit(lastResultError ? 1 : 0);
    process.exit(code === null ? (signal ? 130 : 1) : code);
  });
  child.on("error", (err) => {
    clearInterval(poll);
    process.stderr.write(
      JSON.stringify({ type: "error", error: "steer-driver: " + err.message }) + "\n",
    );
    process.exit(3);
  });
}

main();

#!/usr/bin/env node

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ANSWER_MS = 75 * 1000;
const STDERR_TAIL = 2000;

function log(msg) {
  process.stderr.write(`executor-host: ${msg}\n`);
}

function answerEnv(env, own = false) {
  const out = { ...env };
  if (own) delete out.OCTOPUS_EXECUTOR_OAUTH_TOKEN;
  for (const k of Object.keys(out)) {
    if (k === "OCTOPUS_API_KEY" || k === "CLAUDECODE" || k.startsWith("OCTOPUS_TOKEN_OPTIMIZER")) delete out[k];
  }
  return out;
}

class Answerer {
  constructor({ root, env, command }) {
    this.root = root;
    this.env = env;
    this.command = command || ["bash", path.join(__dirname, "engine-answer.sh")];
    this.home = path.join(root, "home");
    fs.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    this.ready = null;
    this.system = "";
    this.live = new Set();
  }

  start({ engine, model, system, own }) {
    const dir = fs.mkdtempSync(path.join(this.root, "q-"));
    const systemFile = path.join(this.root, "system.md");
    if (system !== this.system) {
      fs.writeFileSync(systemFile, system, { mode: 0o600 });
      this.system = system;
    }
    const [bin, ...args] = this.command;
    const child = spawn(bin, args, {
      cwd: dir,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...answerEnv(this.env, own), ENGINE: engine, MODEL: model, ANSWER_SYSTEM: systemFile, ANSWER_DIR: dir, ANSWER_HOME: this.home },
    });
    const p = { engine, model, system, own: Boolean(own), child, dir, stderr: "", out: "", onEnd: null, ended: null };
    const end = (reply) => {
      if (p.ended) return;
      p.ended = reply;
      this.kill(p);
      if (p.onEnd) p.onEnd(reply);
    };
    child.stdin.on("error", () => {});
    child.stderr.on("data", (d) => {
      p.stderr = (p.stderr + d).slice(-STDERR_TAIL);
    });
    child.stdout.on("data", (d) => {
      p.out += d;
      const i = p.out.indexOf("\n");
      if (i < 0) return;
      let reply;
      try {
        reply = JSON.parse(p.out.slice(0, i));
      } catch {
        reply = { error: p.out.slice(0, 300) };
      }
      end(reply);
    });
    child.on("error", (e) => end({ error: e.message }));
    child.on("close", (code) => end({ error: p.stderr.trim().split("\n").slice(-3).join(" ") || `exit ${code}` }));
    p.end = end;
    this.live.add(p);
    return p;
  }

  kill(p) {
    this.live.delete(p);
    try {
      process.kill(-p.child.pid, "SIGKILL");
    } catch {
    }
    fs.rmSync(p.dir, { recursive: true, force: true });
  }

  warm(job) {
    if (this.ready) this.kill(this.ready);
    this.ready = this.start(job);
  }

  async ask(job, timeout = ANSWER_MS) {
    const started = Date.now();
    let p = this.ready;
    const fits = p && !p.ended && p.engine === job.engine && p.model === job.model && p.own === Boolean(job.own) && p.system === job.system;
    if (!fits) {
      if (p) this.kill(p);
      p = this.start(job);
    }
    this.ready = null;
    const reply = await new Promise((resolve) => {
      if (p.ended) return resolve(p.ended);
      const timer = setTimeout(() => p.end({ error: `no answer in ${Math.round(timeout / 1000)} s` }), timeout);
      p.onEnd = (r) => {
        clearTimeout(timer);
        resolve(r);
      };
      p.child.stdin.end(JSON.stringify({ message: job.message, image: job.image }) + "\n");
    });
    this.warm(job);
    return {
      id: job.id,
      text: String(reply.text || ""),
      error: reply.error ? String(reply.error).slice(0, 600) : "",
      input_tokens: Math.round(Number(reply.input_tokens) || 0),
      output_tokens: Math.round(Number(reply.output_tokens) || 0),
      cost_usd: Number(reply.cost_usd) || 0,
      ms: Date.now() - started,
    };
  }

  close() {
    for (const p of [...this.live]) this.kill(p);
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function serve({ api, key, answerer, fetchFn = fetch, stopped = () => false, pause = 1000 }) {
  const headers = { "X-API-Key": key };
  while (!stopped()) {
    let job = null;
    try {
      const res = await fetchFn(`${api}/internal/executor/next`, { headers, signal: AbortSignal.timeout(40 * 1000) });
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        log(`the daemon refused the executor: ${res.status}`);
        return;
      }
      if (res.status === 200) job = await res.json();
      else if (res.status !== 204) await sleep(pause);
    } catch {
      await sleep(pause);
    }
    if (!job) continue;
    const reply = await answerer.ask(job);
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetchFn(`${api}/internal/executor/answer`, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(reply),
          signal: AbortSignal.timeout(15 * 1000),
        });
        if (res.status < 500) break;
      } catch {
      }
      await sleep(pause);
    }
  }
}

function main() {
  const env = process.env;
  const api = (env.OCTOPUS_API || "").replace(/\/+$/, "");
  if (!api || !env.OCTOPUS_API_KEY) {
    log("OCTOPUS_API and OCTOPUS_API_KEY are required");
    process.exit(2);
  }
  const root = fs.mkdtempSync(path.join(env.TMPDIR || os.tmpdir(), "octopus-executor-"));
  const answerer = new Answerer({ root, env });
  const stop = () => {
    answerer.close();
    process.exit(0);
  };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, stop);
  const parent = Number(process.argv[2]) || 0;
  if (parent > 1) {
    setInterval(() => {
      try {
        process.kill(parent, 0);
      } catch {
        stop();
      }
    }, 2000).unref();
  }
  serve({ api, key: env.OCTOPUS_API_KEY, answerer }).then(stop, (e) => {
    log(e.message);
    stop();
  });
}

if (require.main === module) main();

module.exports = { Answerer, serve, answerEnv };

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { Answerer, serve, answerEnv } = require("./executor-host.js");
const { readers, claudeMessage, split, opencodeConfig } = require("./engine-answer.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "executor-test-"));
const job = (over = {}) => ({ id: "dlg_1", engine: "fake", model: "m", system: "SYS", message: "q?", ...over });

function fake(script, env = {}) {
  return new Answerer({ root: tmp(), env: { PATH: process.env.PATH, ...env }, command: [process.execPath, "-e", script] });
}

const ECHO = `
  const env = process.env;
  const t = Date.now();
  process.stdin.once("data", (d) => {
    const q = JSON.parse(d);
    console.log(JSON.stringify({ text: [env.ENGINE, env.MODEL, require("fs").readFileSync(env.ANSWER_SYSTEM, "utf8"), q.message,
      q.image ? "pic" : "none", env.OCTOPUS_API_KEY || "nokey", Date.now() - t > 300 ? "warm" : "cold"].join(" "), input_tokens: 5, cost_usd: 0.5 }));
    setInterval(() => {}, 1000);
  });`;

test("a question gets its answer, and the next one finds the CLI started", async () => {
  const a = fake(ECHO, { OCTOPUS_API_KEY: "oct_secret" });
  const one = await a.ask(job({ image: { media_type: "image/png", data_base64: "" } }));
  assert.equal(one.text, "fake m SYS q? pic nokey cold");
  assert.deepEqual([one.id, one.input_tokens, one.cost_usd, one.error], ["dlg_1", 5, 0.5, ""]);
  await new Promise((r) => setTimeout(r, 700));
  assert.match((await a.ask(job())).text, /warm$/);
  assert.match((await a.ask(job({ model: "other" }))).text, /fake other .* cold$/);
  const pids = [...a.live].map((p) => p.child.pid);
  a.close();
  await new Promise((r) => setTimeout(r, 200));
  for (const pid of pids) assert.throws(() => process.kill(pid, 0));
  assert.equal(fs.existsSync(a.root), false);
});

test("a CLI that fails or hangs is an error with its reason", async () => {
  const bad = fake(`console.error("no such model"); process.exit(1)`);
  assert.match((await bad.ask(job())).error, /no such model/);
  bad.close();
  const slow = fake(`setInterval(() => {}, 1000)`);
  assert.match((await slow.ask(job(), 100)).error, /no answer in 0 s/);
  slow.close();
});

test("the host polls, answers and stops when the daemon no longer wants it", async () => {
  const seen = [];
  let polls = 0;
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.push([req.method, req.url, req.headers["x-api-key"], body]);
      if (req.method === "POST") return res.writeHead(204).end();
      polls++;
      if (polls === 1) return res.writeHead(204).end();
      if (polls === 2) return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(job()));
      res.writeHead(403).end();
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const a = fake(ECHO);
  await serve({ api: `http://127.0.0.1:${srv.address().port}`, key: "k", answerer: a, pause: 10 });
  a.close();
  srv.close();
  assert.deepEqual(seen.map((s) => s.slice(0, 3)), [
    ["GET", "/internal/executor/next", "k"],
    ["GET", "/internal/executor/next", "k"],
    ["POST", "/internal/executor/answer", "k"],
    ["GET", "/internal/executor/next", "k"],
  ]);
  assert.match(JSON.parse(seen[2][3]).text, /^fake m SYS q\?/);
});

test("the CLI never sees the run's key", () => {
  const env = answerEnv({ OCTOPUS_API_KEY: "a", CLAUDECODE: "1", OCTOPUS_TOKEN_OPTIMIZER_WORKER_OAUTH_TOKEN: "b", OPENAI_API_KEY: "c" });
  assert.deepEqual(env, { OPENAI_API_KEY: "c" });
  const apart = { OCTOPUS_EXECUTOR_OAUTH_TOKEN: "t" };
  assert.deepEqual(answerEnv(apart), apart);
  assert.deepEqual(answerEnv(apart, true), {}, "another login's token reached the tester's own questions");
});

function read(engine, events) {
  const r = readers[engine]();
  for (const e of events) {
    const out = r.line(e);
    if (out) return out;
  }
  return r.end ? r.end() : null;
}

const fixture = (engine, name) =>
  fs
    .readFileSync(path.join(__dirname, "../../internal/engine/testdata", engine, name), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

test("each engine's own output gives one answer or one error", () => {
  for (const [reader, dir] of [["claude", "claude-code"], ["codex", "codex"], ["opencode", "opencode"]]) {
    const ok = read(reader, fixture(dir, "ok.jsonl"));
    assert.ok(ok.text && !ok.error && ok.input_tokens > 0 && ok.output_tokens > 0, `${reader}: ${JSON.stringify(ok)}`);
    const bad = read(reader, fixture(dir, "error.jsonl"));
    assert.ok(bad.error, `${reader}: ${JSON.stringify(bad)}`);
  }
});

test("the picture travels the way each CLI takes it", () => {
  const image = { media_type: "image/jpeg", data_base64: Buffer.from("px").toString("base64") };
  const m = claudeMessage({ message: "q", image });
  assert.equal(m.message.content[0].source.media_type, "image/jpeg");
  assert.equal(m.message.content[1].text, "q");
  const dir = tmp();
  const file = split({ message: "q", image }, dir);
  assert.equal(fs.readFileSync(file, "utf8"), "px");
  assert.equal(fs.readFileSync(path.join(dir, "message.txt"), "utf8"), "q");
  assert.equal(split({ message: "q" }, dir), "");
});

test("OpenCode answers with no tools and no MCP servers", () => {
  const c = opencodeConfig("deepseek-chat", "SYS", {
    PATH: process.env.PATH, OCTOPUS_LLM_PROVIDER: "openai-compatible", OCTOPUS_LLM_BASE_URL: "https://llm.example.com/v1",
    OCTOPUS_MCP_SERVERS: JSON.stringify({ "thulu-browser": { url: "http://x/sse" } }), MCP_TOOLS: "thulu-browser",
  });
  assert.deepEqual(c.mcp, {});
  assert.deepEqual(c.agent.executor.tools, { "*": false });
  assert.equal(c.agent.executor.prompt, "SYS");
  assert.deepEqual(c.provider["openai-compatible"].models["deepseek-chat"].modalities.input, ["text", "image"]);
});

test("engine-run starts the host, hides its variables from the engine and stops it", async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, "snippets/engines"), { recursive: true });
  for (const f of ["i18n.sh", "engine-run.sh"]) fs.copyFileSync(path.join(__dirname, f), path.join(root, "snippets", f));
  fs.writeFileSync(
    path.join(root, "snippets/executor-host.js"),
    `require("fs").writeFileSync(${JSON.stringify(root)} + "/host", process.pid + " " + process.env.OCTOPUS_EXECUTOR + " " + process.env.OCTOPUS_EXECUTOR_OAUTH_TOKEN); setInterval(() => {}, 1000);`,
  );
  fs.writeFileSync(path.join(root, "snippets/engines/fake.sh"), `engine_run() { sleep 0.5; env | grep OCTOPUS_EXECUTOR || echo clean; }\n`);
  const env = { PATH: process.env.PATH, TMPDIR: root, OCTOPUS_ROOT: root, ENGINE: "fake", OCTOPUS_EXECUTOR: "cli",
    OCTOPUS_EXECUTOR_OAUTH_TOKEN: "tok" };
  const r = spawnSync("bash", [path.join(root, "snippets/engine-run.sh")], { env, encoding: "utf8", input: "" });
  assert.equal(r.stdout, "clean\n", r.stderr);
  const [pid, model, token] = fs.readFileSync(path.join(root, "host"), "utf8").split(" ");
  assert.deepEqual([model, token], ["cli", "tok"]);
  assert.throws(() => process.kill(Number(pid), 0));
});

const enginesDir = path.join(__dirname, "engines");
for (const file of fs.readdirSync(enginesDir)) {
  const src = fs.readFileSync(path.join(enginesDir, file), "utf8");
  if (!/^engine_answer\(\)/m.test(src)) continue;
  const engine = path.basename(file, ".sh");
  const bin = /^ENGINE_BIN=(\S+)/m.exec(src)[1];
  test(`${engine} answers through engine-answer.sh`, () => {
    const root = tmp();
    const dirs = Object.fromEntries(["bin", "home", "q", "keep"].map((d) => [d, path.join(root, d)]));
    for (const d of Object.values(dirs)) fs.mkdirSync(d);
    fs.writeFileSync(path.join(root, "system.md"), "SYSTEM-TEXT");
    const ok = path.join(__dirname, "../../internal/engine/testdata", engine, "ok.jsonl");
    fs.writeFileSync(
      path.join(dirs.bin, bin),
      `#!/usr/bin/env bash
case "$1" in login) exit 0 ;; esac
{ printf 'ARG %s\\n' "$@"; env; } >>"${root}/seen"
cat >>"${root}/seen"
for a in "$@"; do case "$a" in *page.png) echo "PICTURE $(wc -c <"$a")" >>"${root}/seen" ;; esac; done
cat "${ok}"
`,
      { mode: 0o755 },
    );
    const env = { PATH: `${dirs.bin}:${process.env.PATH}`, HOME: dirs.home, ENGINE: engine, MODEL: "model-x", ANSWER_SYSTEM: path.join(root, "system.md"),
      ANSWER_DIR: dirs.q, ANSWER_HOME: dirs.keep, OPENAI_API_KEY: "k", LLM_API_KEY: "k", ANTHROPIC_API_KEY: "k",
      OCTOPUS_LLM_PROVIDER: "openai-compatible", OCTOPUS_LLM_BASE_URL: "https://llm.example.com/v1" };
    const r = spawnSync("bash", [path.join(__dirname, "engine-answer.sh")], { env, encoding: "utf8",
      input: JSON.stringify({ message: "MESSAGE-TEXT", image: { media_type: "image/png", data_base64: "aW1hZ2U=" } }) + "\n" });
    const lines = r.stdout.trim().split("\n");
    assert.equal(lines.length, 1, r.stdout + r.stderr);
    const out = JSON.parse(lines[0]);
    assert.ok(out.text && !out.error && out.input_tokens > 0, lines[0]);
    const seen = fs.readFileSync(path.join(root, "seen"), "utf8");
    for (const [what, re] of [["the model", /model-x/], ["the message", /MESSAGE-TEXT/], ["the system prompt", /SYSTEM-TEXT|system\.md/], ["the picture", /aW1hZ2U=|PICTURE +5/]]) {
      assert.match(seen, re, `${engine}: the CLI did not get ${what}`);
    }
  });
}

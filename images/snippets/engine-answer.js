#!/usr/bin/env node

"use strict";

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const num = (v) => Number(v) || 0;

const readers = {
  claude() {
    return {
      line(e) {
        if (e.type !== "result") return null;
        const u = e.usage || {};
        if (e.is_error) return { error: String(e.result || e.subtype || "failed") };
        return {
          text: String(e.result || ""),
          input_tokens: num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens),
          output_tokens: num(u.output_tokens),
          cost_usd: num(e.total_cost_usd),
        };
      },
    };
  },
  codex() {
    let text = "";
    let error = "";
    return {
      line(e) {
        if (e.type === "item.completed" && e.item && e.item.type === "agent_message") text = String(e.item.text || "");
        if (e.type === "error") error = String(e.message || "");
        if (e.type === "turn.failed") return { error: String((e.error && e.error.message) || error || "failed") };
        if (e.type !== "turn.completed") return null;
        const u = e.usage || {};
        return { text, input_tokens: num(u.input_tokens), output_tokens: num(u.output_tokens), cost_usd: 0 };
      },
    };
  },
  opencode() {
    const out = { text: "", input_tokens: 0, output_tokens: 0, cost_usd: 0 };
    let finished = false;
    return {
      line(e) {
        const p = e.part || {};
        if (e.type === "error") {
          const d = (e.error && e.error.data) || {};
          return { error: String(d.message || (e.error && e.error.name) || "failed") };
        }
        if (e.type === "text") out.text += String(p.text || "");
        if (e.type === "step_finish") {
          const t = p.tokens || {};
          const c = t.cache || {};
          out.input_tokens += num(t.input) + num(c.read) + num(c.write);
          out.output_tokens += num(t.output) + num(t.reasoning);
          out.cost_usd += num(p.cost);
          finished = true;
        }
        return null;
      },
      end: () => (finished ? out : null),
    };
  },
};

function question(line) {
  const q = JSON.parse(line);
  if (typeof q.message !== "string" || !q.message) throw new Error("the question has no message");
  return q;
}

function claudeMessage(q) {
  const content = [];
  if (q.image) {
    content.push({ type: "image", source: { type: "base64", media_type: q.image.media_type, data: q.image.data_base64 } });
  }
  content.push({ type: "text", text: q.message });
  return { type: "user", message: { role: "user", content } };
}

function split(q, dir) {
  fs.writeFileSync(path.join(dir, "message.txt"), q.message, { mode: 0o600 });
  if (!q.image) return "";
  const file = path.join(dir, q.image.media_type === "image/png" ? "page.png" : "page.jpg");
  fs.writeFileSync(file, Buffer.from(q.image.data_base64, "base64"), { mode: 0o600 });
  return file;
}

function opencodeConfig(model, system, env) {
  const base = JSON.parse(
    require("child_process").execFileSync(process.execPath, [path.join(__dirname, "opencode-config.js"), model], {
      env: { ...env, OCTOPUS_MCP_SERVERS: "", MCP_TOOLS: "" },
      encoding: "utf8",
    }),
  );
  for (const p of Object.values(base.provider)) {
    p.models[model] = { attachment: true, modalities: { input: ["text", "image"], output: ["text"] } };
  }
  base.mcp = {};
  base.permission = { "*": "deny" };
  base.agent = { executor: { mode: "primary", prompt: system, tools: { "*": false }, permission: { "*": "deny" } } };
  base.default_agent = "executor";
  return base;
}

function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "opencode-config") {
    process.stdout.write(JSON.stringify(opencodeConfig(arg, fs.readFileSync(process.env.ANSWER_SYSTEM, "utf8"), process.env)));
    return;
  }
  const lines = readline.createInterface({ input: process.stdin });
  const reader = cmd && cmd.endsWith("-answer") && readers[cmd.slice(0, -"-answer".length)];
  if (reader) {
    const r = reader();
    let done = false;
    const finish = (out) => {
      if (done || !out) return;
      done = true;
      process.stdout.write(JSON.stringify(out) + "\n");
    };
    lines.on("line", (l) => {
      let e;
      try {
        e = JSON.parse(l);
      } catch {
        return;
      }
      if (e) finish(r.line(e));
    });
    lines.on("close", () => finish(r.end && r.end()));
    return;
  }
  if (cmd !== "split" && cmd !== "claude-question") {
    process.stderr.write(`engine-answer.js: unknown command ${JSON.stringify(cmd || "")}\n`);
    process.exit(2);
  }
  lines.once("line", (l) => {
    const q = question(l);
    if (cmd === "split") process.stdout.write(split(q, arg));
    else process.stdout.write(JSON.stringify(claudeMessage(q)) + "\n");
    lines.close();
    process.stdin.destroy();
  });
}

if (require.main === module) main();

module.exports = { readers, question, claudeMessage, split, opencodeConfig };

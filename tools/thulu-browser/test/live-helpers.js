// Helpers for the tests that run server.js as a child process and read GET /live.

import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

export async function freePort() {
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise((r) => probe.close(r));
  return port;
}

export async function startServer(env = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(HERE, "..", "server.js")], {
    env: { ...process.env, PORT: String(port), LISTEN_HOST: "127.0.0.1", OCTOPUS_API: "http://127.0.0.1:9", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("thulu-browser did not start in time")), 15000);
    child.stdout.on("data", (d) => {
      if (String(d).includes("listening on")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => reject(new Error(`thulu-browser exited early (${code})`)));
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

export async function connect(base, key, query = "") {
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const headers = key ? { "X-API-Key": key } : {};
  await client.connect(new SSEClientTransport(new URL(`${base}/sse?${query}`), {
    requestInit: { headers },
    eventSourceInit: { fetch: (url, init) => fetch(url, { ...init, headers: { ...init?.headers, ...headers } }) },
  }));
  return client;
}

export const textOf = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");

/** Calls a tool and throws with its text when it answered isError. */
export async function call(client, name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(textOf(r));
  return textOf(r);
}

/**
 * Opens GET /live and parses its events. `events` grows as they arrive; `waitFor(pred)` resolves
 * with the first event (from the start) that matches.
 */
export async function openLive(base, key, query = "") {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/live${query ? `?${query}` : ""}`, {
    headers: key ? { "X-API-Key": key } : {}, signal: ctrl.signal,
  });
  const live = { res, status: res.status, events: [], comments: [], closed: false, close: () => ctrl.abort() };
  if (res.status !== 200) {
    live.body = await res.text();
    return live;
  }
  const waiters = [];
  const check = () => {
    for (const w of [...waiters]) {
      const hit = live.events.find(w.pred);
      if (hit) {
        waiters.splice(waiters.indexOf(w), 1);
        clearTimeout(w.timer);
        w.resolve(hit);
      }
    }
  };
  live.waitFor = (pred, ms = 15000) => new Promise((resolve, reject) => {
    const hit = live.events.find(pred);
    if (hit) return resolve(hit);
    const w = { pred, resolve, timer: setTimeout(() => {
      waiters.splice(waiters.indexOf(w), 1);
      reject(new Error(`no matching live event in ${ms} ms; got ${live.events.map((e) => e.event).join(",")}`));
    }, ms) };
    waiters.push(w);
  });
  (async () => {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          let event = "message";
          const data = [];
          for (const line of block.split("\n")) {
            if (line.startsWith(":")) live.comments.push(line.slice(1).trim());
            else if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
          }
          if (!data.length) continue;
          const raw = data.join("\n");
          let parsed = raw;
          if (event !== "frame") {
            try { parsed = JSON.parse(raw); } catch {}
          }
          live.events.push({ event, data: parsed, at: Date.now() });
          check();
        }
      }
    } catch {}
    live.closed = true;
  })();
  return live;
}

/** A local site with a few pages and a form that PATCHes /preferences. */
export function startSite() {
  const pages = {
    "/": `<!doctype html><title>Home</title><h1>Home</h1><a id="go" href="/settings">Ajustes</a>
      <button id="burst" onclick="let n=0;const i=setInterval(()=>{document.body.style.background=n%2?'#fff':'#eee';if(++n>40)clearInterval(i)},16)">Burst</button>`,
    "/settings": `<!doctype html><title>Settings</title><h1>Ajustes</h1>
      <input id="email" placeholder="Email"><input id="pw" type="text" placeholder="Token">
      <input id="password" type="password">
      <button id="save" onclick="fetch('/preferences',{method:'PATCH',body:'{}'}).then(()=>{document.getElementById('msg').textContent='Guardado'})">Guardar</button>
      <p id="msg"></p>`,
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (req.method === "PATCH" && url.pathname === "/preferences") {
      res.setHeader("content-type", "application/json");
      return res.end("{}");
    }
    const html = pages[url.pathname];
    if (!html) { res.statusCode = 404; return res.end("nope"); }
    res.setHeader("content-type", "text/html");
    res.end(html);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () =>
    resolve({ server, origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

export const sessionIdOf = (text) => /session_id: ([0-9a-f-]+)/i.exec(text)[1];

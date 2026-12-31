
import http from "node:http";
import https from "node:https";

import { FrameGate } from "../lib/live-bus.js";

const FPS = Number(process.env.EVIDENCE_LIVE_FPS ?? 4);

export function livePush({ api, key, batch, run, fps = FPS }) {
  if (!(fps > 0)) return null;
  const enc = encodeURIComponent;
  const url = new URL(`${String(api).replace(/\/+$/, "")}/evidence/jobs/${enc(batch)}/runs/${enc(run)}/live`);
  let open = true;
  let full = false;
  let req = null;
  const stop = () => {
    open = false;
    gate.stop();
  };
  const connect = () => {
    req = (url.protocol === "https:" ? https : http).request(url, { method: "POST", agent: false,
      headers: { "X-API-Key": key, "Content-Type": "application/x-ndjson", "Transfer-Encoding": "chunked" } });
    req.on("response", (res) => { stop(); res.resume(); req.destroy(); });
    req.on("error", stop);
    req.on("close", stop);
    req.on("drain", () => { full = false; });
    req.on("socket", (s) => s.unref?.());
  };
  const write = (event, data) => {
    if (!open) return;
    if (!req) connect();
    full = !req.write(`${JSON.stringify({ event, data })}\n`);
  };
  const gate = new FrameGate(fps, (frame) => {
    if (!full) write("frame", Buffer.from(frame.data).toString("base64"));
  });
  return {
    event: write,
    frame: (f) => { if (open) gate.push(f); },
    close() {
      if (!open) return;
      stop();
      req?.end();
    },
  };
}

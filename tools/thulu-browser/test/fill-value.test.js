import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { after, before, test } from "node:test";

import { chromiumMissing } from "./chromium.js";

async function missing() {
  const reason = await chromiumMissing();
  if (reason) return reason;
  try { execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-version"], { stdio: "ignore" }); } catch { return "ffmpeg is not installed"; }
  return false;
}
const skip = await missing();

const page = `<!doctype html><html lang="en"><title>Qty</title><body style="padding:32px">
<label>Quantity <input id="qty" type="number" value="1"></label>
<label>Phone <input id="phone" type="text"></label>
<script>
  const q = document.getElementById("qty");
  q.addEventListener("input", () => { if (q.value === "") q.value = "1"; });
  const p = document.getElementById("phone");
  p.addEventListener("input", () => {
    const d = p.value.replace(/\\D/g, "").slice(0, 10);
    p.value = d.length > 2 ? "(" + d.slice(0, 2) + ") " + d.slice(2) : d;
  });
</script></body></html>`;

let app, mod;
before(async () => {
  if (skip) return;
  app = await new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(page);
    }).listen(0, "127.0.0.1", () => resolve(s));
  });
  mod = { ...(await import("../evidence/render.js")), ...(await import("../evidence/schema.js")), ...(await import("../lib/browser.js")) };
});
after(async () => {
  if (skip) return;
  await mod.closeBrowser();
  app.close();
});

test("a fill leaves its value in a field that refills itself, and keeps a mask's formatting", { skip }, async () => {
  const take = mod.parseTake({
    version: 1, title: "Qty", base_url: `http://127.0.0.1:${app.address().port}`, viewport: { width: 640, height: 400 },
    steps: [
      { kind: "goto", url: "/" },
      { kind: "fill", target: "#qty", value: "3" },
      { kind: "fill", target: "#phone", value: "1123456789" },
      { kind: "verify", case: "TC-1", check: "value", target: "#qty", expected: "3" },
      { kind: "verify", case: "TC-2", check: "value", target: "#phone", expected: "(11) 23456789" },
    ],
  });
  const b = await mod.renderTake(take, { library: {}, pace: 0.2 });
  const [qty, phone] = b.runs[0].verdicts;
  assert.equal(qty.pass, true, `the quantity holds 3, not 13: ${qty.observed}`);
  assert.equal(phone.pass, true, `the mask's own formatting stays: ${phone.observed}`);
});

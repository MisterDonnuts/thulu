import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { classify, describeWrites, normalizePath, requestsFor } from "../lib/requests.js";

function fakePage() {
  return new EventEmitter();
}
const req = (method, url, postData = null) => ({ method: () => method, url: () => url, postData: () => postData });

test("normalizePath folds ids, uuids and long hex segments", () => {
  assert.equal(normalizePath("/users/42/posts"), "/users/:id/posts");
  assert.equal(normalizePath("/runs/0b6d2f0a-5c1e-4f3a-9d2b-7c1e2f3a4b5c"), "/runs/:id");
  assert.equal(normalizePath("/blob/0123456789abcdef0123"), "/blob/:id");
  assert.equal(normalizePath("/preferences"), "/preferences");
  assert.equal(normalizePath("/v2/items"), "/v2/items", "a short alphanumeric segment stays");
});

test("GET, HEAD and OPTIONS never count; POST, PUT, PATCH and DELETE do", () => {
  for (const m of ["GET", "HEAD", "OPTIONS"]) assert.equal(classify(m, "http://a/x", null).write, false);
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(classify(m, "http://a/x", "x=1").write, true);
});

test("GraphQL: a query is a read, a mutation a write with its name, a persisted query a write", () => {
  assert.deepEqual(classify("POST", "http://a/graphql", JSON.stringify({ query: "query Me { me { id } }" })), { write: false });
  assert.deepEqual(classify("POST", "http://a/graphql", JSON.stringify({ query: "{ me { id } }" })), { write: false });
  assert.deepEqual(classify("POST", "http://a/graphql",
    JSON.stringify({ query: "mutation SaveTheme($t: String) { save(t: $t) }" })), { write: true, op: "SaveTheme" });
  assert.deepEqual(classify("POST", "http://a/graphql",
    JSON.stringify([{ query: "query A { a }" }, { query: "mutation B { b }" }])), { write: true, op: "B" });
  assert.equal(classify("POST", "http://a/graphql",
    JSON.stringify({ operationName: "Hidden", extensions: { persistedQuery: { sha256Hash: "abc" } } })).write, true);
});

test("the log counts writes per method and normalized path, only to the given origins", () => {
  const page = fakePage();
  const log = requestsFor(page);
  assert.equal(requestsFor(page), log, "one log per page");
  page.emit("request", req("GET", "https://app.test/preferences"));
  page.emit("request", req("PATCH", "https://app.test/preferences?x=secret"));
  page.emit("request", req("PATCH", "https://app.test/preferences"));
  page.emit("request", req("DELETE", "https://app.test/items/12"));
  page.emit("request", req("DELETE", "https://app.test/items/13"));
  page.emit("request", req("POST", "https://analytics.test/collect", "e=1"));
  page.emit("request", req("POST", "data:text/plain,x"));
  const writes = log.writes({ origins: ["https://app.test"] });
  assert.deepEqual(writes, [
    { method: "PATCH", path: "/preferences", count: 2 },
    { method: "DELETE", path: "/items/:id", count: 2 },
  ]);
  assert.deepEqual(log.writes({ origins: ["app.test"] }), writes, "a bare host works as an origin");
  assert.equal(JSON.stringify(log.entries).includes("secret"), false, "query strings are never kept");
  assert.equal(describeWrites(writes), "PATCH /preferences ×2, DELETE /items/:id ×2");
});

test("since filters older writes and the log stops at 500 entries", () => {
  const page = fakePage();
  const log = requestsFor(page);
  for (let i = 0; i < 600; i++) page.emit("request", req("POST", `https://app.test/n/${i}`, "a=1"));
  assert.equal(log.entries.length, 500);
  assert.deepEqual(log.writes({ origins: ["https://app.test"] }), [{ method: "POST", path: "/n/:id", count: 500 }]);
  assert.deepEqual(log.writes({ origins: ["https://app.test"], since: Date.now() + 1000 }), []);
});

test("openedUrl: the URL the page was loaded from when the app moved itself, the current one once it was used", async (t) => {
  const { chromiumMissing } = await import("./chromium.js");
  if (await chromiumMissing()) return t.skip("no chromium");
  const http = await import("node:http");
  const { chromium } = await import("playwright");
  const { openedUrl, watchTouches } = await import("../lib/requests.js");
  const server = http.createServer((_, res) => {
    res.setHeader("content-type", "text/html");
    res.end(`<script>if (location.pathname.startsWith("/store/")) history.replaceState(null, "", "/catalog");</script>
      <a href="#" onclick="history.pushState(null, '', '/catalog/tools'); return false">Tools</a>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    requestsFor(page);
    await watchTouches(page);
    await page.goto(`${origin}/store/7`);
    assert.equal(page.url(), `${origin}/catalog`);
    assert.equal(await openedUrl(page), `${origin}/store/7`, "the app's own redirect is not where to start");
    await page.click("text=Tools");
    assert.equal(await openedUrl(page), `${origin}/catalog/tools`, "after a click the page is where it was taken");
    await page.goto(`${origin}/plain`);
    assert.equal(await openedUrl(page), `${origin}/plain`);
  } finally {
    await browser.close();
    server.close();
  }
});

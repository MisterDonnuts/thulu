import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ApiModule from "./api";

const calls: Array<{ method: string; path: string; body?: unknown }> = [];

vi.mock("./api", async (importOriginal) => {
  const real = await importOriginal<typeof ApiModule>();
  const rec =
    (method: string) =>
    (path: string, body?: unknown): Promise<unknown> => {
      calls.push(body === undefined ? { method, path } : { method, path, body });
      return Promise.resolve({ ok: true });
    };
  return {
    ...real,
    api: { get: rec("GET"), post: rec("POST"), patch: rec("PATCH"), del: rec("DELETE") },
  };
});

import { ApiError } from "./api";
import {
  caseFromTask,
  createCollection,
  createFeature,
  decideCandidate,
  decideCandidates,
  deleteCollection,
  deleteFeature,
  ERR,
  errorCode,
  getAccountRequests,
  getBatch,
  getCandidate,
  getCasePage,
  getCollection,
  getLibrary,
  getProjects,
  getSummary,
  getTaskLibraryLinks,
  listBatches,
  listCandidates,
  listCollections,
  listEnvironments,
  listFeatures,
  patchCase,
  runCases,
  runCollection,
  saveCollection,
  setMembership,
  undoCandidates,
  updateFeature,
} from "./tests-api";

const last = () => calls[calls.length - 1];

beforeEach(() => {
  calls.length = 0;
});

describe("tests-api reads", () => {
  it("lists projects and a project's summary, library and account requests", async () => {
    await getProjects();
    expect(last()).toEqual({ method: "GET", path: "/evidence/projects" });
    await getSummary("p1");
    expect(last().path).toBe("/evidence/projects/p1/summary");
    await getAccountRequests("p1");
    expect(last().path).toBe("/evidence/projects/p1/account-requests");
  });

  it("sends `none` for cases without a project", async () => {
    await getSummary("");
    expect(last().path).toBe("/evidence/projects/none/summary");
    await getLibrary("none");
    expect(last().path).toBe("/evidence/projects/none/library");
  });

  it("drops the default library filter and an empty query, trims and encodes the rest", async () => {
    await getLibrary("p1", "all", "  ");
    expect(last().path).toBe("/evidence/projects/p1/library");
    await getLibrary("p1", "failing", " inicio de sesión ");
    expect(last().path).toBe(
      "/evidence/projects/p1/library?filter=failing&q=inicio+de+sesi%C3%B3n",
    );
  });

  it("reads a case page by key with optional environment and run", async () => {
    await getCasePage("EV-14");
    expect(last().path).toBe("/evidence/cases/EV-14/page");
    await getCasePage("EV-14", "e1", "r9");
    expect(last().path).toBe("/evidence/cases/EV-14/page?environment_id=e1&run_id=r9");
    await getCasePage("EV-14", undefined, "r9");
    expect(last().path).toBe("/evidence/cases/EV-14/page?run_id=r9");
  });

  it("filters batches for Corridas, leaving out `where=all`", async () => {
    await listBatches();
    expect(last().path).toBe("/evidence/batches");
    await listBatches({ project_id: "p1", where: "all", limit: 50 });
    expect(last().path).toBe("/evidence/batches?project_id=p1&limit=50");
    await listBatches({
      project_id: "p1",
      where: "production",
      collection_id: "c1",
      environment_id: "e2",
    });
    expect(last().path).toBe(
      "/evidence/batches?project_id=p1&environment_id=e2&collection_id=c1&where=production",
    );
    await getBatch("b1");
    expect(last().path).toBe("/evidence/batches/b1");
  });

  it("lists environments, all or of one project", async () => {
    await listEnvironments();
    expect(last().path).toBe("/evidence/environments");
    await listEnvironments("p1");
    expect(last().path).toBe("/evidence/environments?project_id=p1");
  });

  it("passes the browser zone to the collections list (the seed uses it)", async () => {
    await listCollections("p1", "America/Argentina/Buenos_Aires");
    expect(last().path).toBe(
      "/evidence/projects/p1/collections?tz=America%2FArgentina%2FBuenos_Aires",
    );
    await getCollection("c1");
    expect(last().path).toBe("/evidence/collections/c1");
  });

  it("lists pending candidates, and decided ones only with `since`", async () => {
    await listCandidates("p1");
    expect(last().path).toBe("/evidence/projects/p1/candidates?state=pending");
    await listCandidates("p1", "pending", "2026-12-08T00:00:00Z");
    expect(last().path).toBe("/evidence/projects/p1/candidates?state=pending");
    await listCandidates("p1", "decided", "2026-12-08T00:00:00Z");
    expect(last().path).toBe(
      "/evidence/projects/p1/candidates?state=decided&since=2026-12-08T00%3A00%3A00Z",
    );
    await getCandidate("k1");
    expect(last().path).toBe("/evidence/candidates/k1");
  });

  it("reads features and a task's library links", async () => {
    await listFeatures("p1");
    expect(last().path).toBe("/evidence/projects/p1/features");
    await getTaskLibraryLinks("t1");
    expect(last().path).toBe("/evidence/tasks/t1/library");
  });
});

describe("tests-api writes", () => {
  it("patches a case and creates one from a task", async () => {
    await patchCase("EV-3", { state: "archived" });
    expect(last()).toEqual({
      method: "PATCH",
      path: "/evidence/cases/EV-3",
      body: { state: "archived" },
    });
    await caseFromTask({ task_id: "t1", case: "TC-1", force: true });
    expect(last()).toEqual({
      method: "POST",
      path: "/evidence/cases/from-task",
      body: { task_id: "t1", case: "TC-1", force: true },
    });
  });

  it("runs cases on one environment", async () => {
    await runCases("e1", ["EV-1", "EV-2"]);
    expect(last()).toEqual({
      method: "POST",
      path: "/evidence/runs",
      body: { environment_id: "e1", case_ids: ["EV-1", "EV-2"] },
    });
  });

  it("creates, saves with the version, runs and deletes collections", async () => {
    await createCollection("p1", { name: "Smoke", case_ids: ["EV-1"] });
    expect(last()).toEqual({
      method: "POST",
      path: "/evidence/projects/p1/collections",
      body: { name: "Smoke", case_ids: ["EV-1"] },
    });
    await saveCollection("c1", 3, { name: "Smoke", version: 99 } as never);
    expect(last()).toEqual({
      method: "PATCH",
      path: "/evidence/collections/c1",
      body: { name: "Smoke", version: 3 },
    });
    await runCollection("c1");
    expect(last()).toEqual({ method: "POST", path: "/evidence/collections/c1/run", body: {} });
    await runCollection("c1", ["e2"]);
    expect(last().body).toEqual({ environment_ids: ["e2"] });
    await deleteCollection("c1");
    expect(last()).toEqual({ method: "DELETE", path: "/evidence/collections/c1" });
  });

  it("posts membership changes as given (the undo body goes back the same way)", async () => {
    const body = { case_ids: ["EV-3"], add: ["c1"], remove: [] };
    await setMembership(body);
    expect(last()).toEqual({ method: "POST", path: "/evidence/collections/membership", body });
  });

  it("decides candidates one by one, in bulk, and undoes", async () => {
    await decideCandidate("k1", { action: "merge" });
    expect(last()).toEqual({
      method: "POST",
      path: "/evidence/candidates/k1/decide",
      body: { action: "merge" },
    });
    await decideCandidates(["k1", "k2"], "approve");
    expect(last()).toEqual({
      method: "POST",
      path: "/evidence/candidates/decide",
      body: { ids: ["k1", "k2"], action: "approve" },
    });
    await undoCandidates(["k1"]);
    expect(last()).toEqual({
      method: "POST",
      path: "/evidence/candidates/undo",
      body: { ids: ["k1"] },
    });
  });

  it("creates, updates and deletes features", async () => {
    await createFeature("p1", { name: "Descargas", critical: true });
    expect(last()).toEqual({
      method: "POST",
      path: "/evidence/projects/p1/features",
      body: { name: "Descargas", critical: true },
    });
    await updateFeature("f1", { status: "active" });
    expect(last()).toEqual({
      method: "PATCH",
      path: "/evidence/features/f1",
      body: { status: "active" },
    });
    await deleteFeature("f1");
    expect(last()).toEqual({ method: "DELETE", path: "/evidence/features/f1" });
  });

  it("encodes ids in paths", async () => {
    await getCasePage("a/b");
    expect(last().path).toBe("/evidence/cases/a%2Fb/page");
  });
});

describe("errorCode", () => {
  it("reads the catalog key of an API error body", () => {
    const err = new ApiError(409, "changed", { error: "x", code: ERR.collectionChanged });
    expect(errorCode(err)).toBe("evidence.errors.collection_changed");
  });

  it("is empty for other errors and bodies without a code", () => {
    expect(errorCode(new Error("boom"))).toBe("");
    expect(errorCode(new ApiError(500, "HTTP 500"))).toBe("");
    expect(errorCode(new ApiError(400, "bad", { code: 4 }))).toBe("");
  });
});

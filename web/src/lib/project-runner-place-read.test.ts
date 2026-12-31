// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted((): { runners: unknown; status: number; patched: unknown[] } => ({
  runners: null,
  status: 500,
  patched: [],
}));

vi.mock("./api", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    ApiError,
    api: {
      get: (path: string) => {
        if (path !== "/runners") return Promise.reject(new ApiError(500, "no folders"));
        return db.runners
          ? Promise.resolve(db.runners)
          : Promise.reject(new ApiError(db.status, "runners did not answer"));
      },
      patch: (_path: string, body: Record<string, string>) => {
        db.patched.push(body);
        return Promise.resolve({ id: "p1", name: "Web", ...body });
      },
    },
  };
});

import { runnerPlace } from "./project-runner-place";

const onMachine = { id: "p1", name: "Web", runner_id: "r1", runner_path: "/Users/a/code/web" };
const mac = { id: "r1", name: "Mac", created_at: "2026-12-01T10:00:00Z" };

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const where = () => el<HTMLSelectElement>("where");
const retry = () => document.querySelector<HTMLButtonElement>("[data-load-retry]");

function mount() {
  document.body.innerHTML = `<section id="panel" hidden><button id="save"></button>
    <div class="form-stack"><div class="field"><select id="where"></select></div>
    <div id="field"><input id="path" /><datalist id="list"></datalist></div><div id="note"></div></div></section>`;
  return runnerPlace(
    {
      where: where(),
      path: el<HTMLInputElement>("path"),
      pathField: el("field"),
      list: el<HTMLDataListElement>("list"),
      note: el("note"),
      save: el<HTMLButtonElement>("save"),
      panel: el("panel"),
    },
    () => undefined,
  );
}

beforeEach(() => {
  db.runners = null;
  db.status = 500;
  db.patched = [];
});

describe("runnerPlace when the machines do not load", () => {
  it("keeps the project on its machine through a save", async () => {
    await mount().render(onMachine);
    expect(where().value).toBe("r1");
    expect(el("field").hidden).toBe(false);
    el("save").click();
    await vi.waitFor(() => expect(db.patched).toHaveLength(1));
    expect(db.patched[0]).toEqual({ runner_id: "r1", runner_path: "/Users/a/code/web" });
  });

  it("says so, and Try again brings the machines", async () => {
    await mount().render(onMachine);
    expect(el("panel").textContent).toContain("runners did not answer");
    db.runners = [mac];
    retry()?.click();
    await vi.waitFor(() => expect(retry()).toBeNull());
    expect(where().selectedOptions[0].textContent).toContain("Mac");
  });

  it("shows the panel for a project in Thulu too: a machine may exist", async () => {
    await mount().render({ id: "p1", name: "Web" });
    expect(el("panel").hidden).toBe(false);
    expect(retry()).not.toBeNull();
  });

  it("stays out of the way where Thulu runs nothing on machines", async () => {
    db.status = 503;
    await mount().render({ id: "p1", name: "Web" });
    expect(el("panel").hidden).toBe(true);
    expect(retry()).toBeNull();
  });

  it("keeps the folder being typed when Try again answers", async () => {
    await mount().render(onMachine);
    el<HTMLInputElement>("path").value = "/Users/a/code/other";
    db.runners = [mac];
    retry()?.click();
    await vi.waitFor(() => expect(retry()).toBeNull());
    expect(el<HTMLInputElement>("path").value).toBe("/Users/a/code/other");
  });
});

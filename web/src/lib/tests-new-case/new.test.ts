// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  get: [] as string[],
  post: [] as Array<{ path: string; body: unknown }>,
  conv: [] as unknown[],
  disabled: [] as boolean[],
  es: [] as FakeES[],
}));

interface FakeES {
  url: string;
  readyState: number;
  listeners: Map<string, Array<(e: { data: string }) => void>>;
  emit(name: string, data: unknown): void;
}

const routes = vi.hoisted(() => new Map<string, unknown>());

vi.mock("../api", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public body?: unknown,
    ) {
      super(message);
    }
  }
  return {
    ApiError,
    api: {
      get: vi.fn((path: string) => {
        calls.get.push(path);
        for (const [prefix, value] of routes) {
          if (path.startsWith(prefix)) return Promise.resolve(value);
        }
        return Promise.reject(new ApiError(404, "not found"));
      }),
      post: vi.fn((path: string, body: unknown) => {
        calls.post.push({ path, body });
        if (path.endsWith("/save"))
          return Promise.resolve({
            case: { id: "k1", key: "EV-6", title: "Dark mode off" },
            runs: [
              {
                collection_id: "c1",
                name: "Humo",
                trigger: "deploy",
                next_run_at: null,
                environments: [
                  { id: "e1", label: "Staging", kind: "project", is_production: false },
                ],
              },
            ],
            warnings: [],
          });
        return Promise.resolve({
          recording: { id: "r9", chat_id: "c9", status: "open", mode: "new", environment_id: "e1" },
          case: { id: "k9", key: "D-1" },
          agent: { type: "tester", name: "Tester" },
        });
      }),
      del: vi.fn(() => Promise.resolve(null)),
    },
  };
});

vi.mock("../chat/conversation", () => ({
  ChatConversation: class {
    constructor(_parent: HTMLElement, host: unknown) {
      calls.conv.push(host);
    }
    load() {
      return Promise.resolve();
    }
    setDisabled(disabled: boolean) {
      calls.disabled.push(disabled);
    }
    destroy() {
      // nothing to release
    }
  },
}));

vi.mock("../events", () => ({
  CHAT_TOPIC: "chat",
  events: { subscribe: () => () => undefined },
}));

import type { TestsCtx } from "../tests/context";
import { parseRoute } from "../tests/router";
import { view } from "../tests/views/new";
import type { RecordingView } from "./api";
import { barState, fitHeight, pausedFrom, pollWanted } from "./live";
import { fromLine, taskRef } from "./prescreen";

class ES implements FakeES {
  static readonly CLOSED = 2;
  readyState = 0;
  listeners = new Map<string, Array<(e: { data: string }) => void>>();
  constructor(public url: string) {
    calls.es.push(this);
  }
  addEventListener(name: string, fn: (e: { data: string }) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
  }
  emit(name: string, data: unknown) {
    const raw = typeof data === "string" ? data : JSON.stringify(data);
    for (const fn of this.listeners.get(name) ?? []) fn({ data: raw });
  }
  close() {
    this.readyState = ES.CLOSED;
  }
}

function ctxFor(hash: string, search = "?project=p1"): TestsCtx & { go: ReturnType<typeof vi.fn> } {
  const ctl = new AbortController();
  return {
    signal: ctl.signal,
    project: null,
    projectId: "p1",
    route: parseRoute({ search, hash }),
    canWrite: true,
    canAdmin: false,
    isPerson: true,
    tz: "UTC",
    go: vi.fn(),
    takeHandoff: () => undefined,
    setTabCount: () => undefined,
    toast: () => undefined,
    undoToast: () => undefined,
    collections: {} as TestsCtx["collections"],
    confirmLeave: () => Promise.resolve(true),
  } as TestsCtx & { go: ReturnType<typeof vi.fn> };
}

const env = {
  id: "e1",
  kind: "project",
  project_id: "p1",
  name: "staging",
  display_name: "Staging",
  base_url: "https://staging.example.dev",
  is_production: false,
  secret_names: ["QA_EMAIL", "QA_PASSWORD"],
  can: { record: { allowed: true } },
};

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  calls.get.length = 0;
  calls.post.length = 0;
  calls.conv.length = 0;
  calls.disabled.length = 0;
  calls.es.length = 0;
  routes.clear();
  routes.set("/evidence/environments", { environments: [env] });
  routes.set("/evidence/projects/p1/account-requests", { requests: [], credentials_url: "" });
  routes.set("/evidence/recording-agents", {
    agents: [{ type: "tester", name: "Tester", browser: true, ready: true }],
    auto: "tester",
  });
  routes.set("/evidence/recordings?", { recordings: [] });
  vi.stubGlobal("EventSource", ES);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  // jsdom has no layout: the tab strip scrolls the picked tab into view.
  Element.prototype.scrollIntoView = () => undefined;
  document.body.innerHTML = '<div id="host"></div>';
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("Nuevo caso view", () => {
  it("mounts the pre-screen on #new", async () => {
    const host = document.getElementById("host") as HTMLElement;
    const m = view.mount(host, ctxFor("#new"));
    await settle();
    expect(view.wide).toBe(true);
    expect(host.querySelector("h1")?.textContent).toBe("New case");
    expect(host.querySelector<HTMLSelectElement>("#tnc-env")?.value).toBe("e1");
    expect(
      host.querySelector<HTMLSelectElement>("#tnc-acct")?.selectedOptions[0]?.textContent,
    ).toBe("QA");
    expect(calls.es).toHaveLength(0);
    m.destroy();
  });

  it("reads from_task, from_tc and feature and sends them with the start", async () => {
    routes.set("/tasks/19c9db00aabbccdd/test-cases", [
      {
        id: "tc1",
        key: "TC-8",
        title: "Dark mode off",
        steps: "1. Open Settings",
        expected: "The app is light",
      },
    ]);
    routes.set("/tasks/19c9db00aabbccdd", { id: "19c9db00aabbccdd", title: "Modo oscuro" });
    const host = document.getElementById("host") as HTMLElement;
    const ctx = ctxFor("#new", "?project=p1&from_task=19c9db00aabbccdd&from_tc=tc1&feature=f1");
    view.mount(host, ctx);
    await settle();
    expect(host.querySelector(".tnc-from")?.textContent).toBe("From TC-8 of “Modo oscuro”.");
    const area = host.querySelector<HTMLTextAreaElement>("#tnc-what");
    expect(area?.value).toBe("Dark mode off\n\n1. Open Settings\n\nPasses if:\nThe app is light");
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(calls.post[0]?.path).toBe("/evidence/recordings");
    expect(calls.post[0]?.body).toMatchObject({
      project_id: "p1",
      environment_id: "e1",
      account: { label: "QA", secrets: ["QA_EMAIL", "QA_PASSWORD"] },
      from: { task_id: "19c9db00aabbccdd", test_case_id: "tc1" },
      feature_id: "f1",
    });
    expect(ctx.go).toHaveBeenCalledWith({ view: "new", recordingId: "r9" }, { replace: true });
  });

  it("resumes a recording on #new:<id> with the plain chat, the live view and the case", async () => {
    routes.set("/evidence/recordings/r1", {
      recording: {
        id: "r1",
        status: "open",
        mode: "new",
        chat_id: "c1",
        environment: { id: "e1", label: "Staging", kind: "project", is_production: false },
        account_label: "QA",
        created_by: "ana",
        created_at: "",
      },
      case: {
        id: "k1",
        key: "D-1",
        title: "",
        state: "draft",
        has_take: false,
        take_updated_at: null,
        source_test_case_id: "",
      },
      replay: null,
      proposal: null,
      can_save: { allowed: false, code: "replay_pending" },
    });
    routes.set("/chats/c1", {
      id: "c1",
      agent_type: "tester",
      title: "",
      status: "running",
      updated_at: "",
    });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    expect(host.querySelector("[data-ctx]")?.textContent).toBe("Staging · QA");
    expect(calls.conv[0]).toMatchObject({ variant: "plain", sendMode: "steer", commands: [] });
    expect(calls.es[0]?.url).toContain("/chats/c1/browser/live");
    expect(host.querySelector('[data-bar="pause"]')).not.toBeNull();
    calls.es[0].emit("snapshot", {
      take: { title: "Dark mode off", steps: [{ index: 1, label: "Open the app" }], checks: [] },
    });
    expect(host.querySelector(".tnc-ttl")?.textContent).toBe("Dark mode off");
    expect(host.querySelector(".tnc-step-tx")?.textContent).toBe("Open the app");
    calls.es[0].emit("unavailable", { code: "old_browser", message: "" });
    expect(host.querySelector(".tnc-vp-msg")?.textContent).toContain("predates the live view");
  });

  it("draws a step's label in the bar inside a take, and an unfinished check under Pasa si", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".tnc-bar-text")?.textContent ?? "";
    calls.es[0].emit("activity", {
      tool: "browser_click",
      what: '"Más información"',
      state: "start",
    });
    expect(bar()).toBe('Clicks "Más información"');
    calls.es[0].emit("take", { state: "started", title: "Portada" });
    calls.es[0].emit("step", { index: 1, kind: "goto", label: "Abrir https://example.org/" });
    calls.es[0].emit("activity", {
      tool: "browser_navigate",
      what: "Abro la portada",
      state: "start",
    });
    expect(bar()).not.toContain("Opens");
    calls.es[0].emit("step_start", {
      index: 1,
      kind: "goto",
      label: "Abro la portada",
      in_take: true,
    });
    expect(bar()).toBe("Abro la portada");
    calls.es[0].emit("activity", {
      tool: "browser_navigate",
      what: "Abro la portada",
      state: "done",
    });
    expect(bar()).toBe("Abro la portada");
    calls.es[0].emit("step", { index: 1, kind: "goto", label: "Abro la portada" });
    calls.es[0].emit("step_start", {
      index: 2,
      kind: "verify",
      label: "Dice Example Domain",
      in_take: true,
    });
    const steps = [...host.querySelectorAll(".tnc-step-tx")].map((e) => e.textContent);
    expect(steps).toEqual(["Abro la portada"]);
    expect(host.querySelector(".tnc-check-doing")?.textContent).toBe("Dice Example Domain");
  });

  it("stops naming a step in the bar once it landed: checked, done or failed", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".tnc-bar-text")?.textContent ?? "";
    calls.es[0].emit("take", { state: "started", title: "Portada" });
    calls.es[0].emit("step_start", {
      index: 2,
      kind: "verify",
      label: "Dice Example Domain",
      in_take: true,
    });
    expect(bar()).toBe("Dice Example Domain");
    // Another entry landing leaves the bar alone.
    calls.es[0].emit("step", { index: 1, kind: "goto", label: "Abrir la portada" });
    expect(bar()).toBe("Dice Example Domain");
    calls.es[0].emit("check", { index: 2, label: "Dice Example Domain", ok: false });
    expect(bar()).toBe("Working");
    calls.es[0].emit("step_start", {
      index: 3,
      kind: "click",
      label: "Toca Learn more",
      in_take: true,
    });
    calls.es[0].emit("step_failed", { index: 3, error: "no element" });
    expect(bar()).toBe("Working");
    calls.es[0].emit("step_start", {
      index: 4,
      kind: "click",
      label: "Toca Learn more",
      in_take: true,
    });
    calls.es[0].emit("step", { index: 4, kind: "click", label: "Toca Learn more" });
    expect(bar()).toBe("Working");
  });

  it("paints the done state after Guardar and keeps it", async () => {
    routes.set(
      "/evidence/recordings/r1",
      recording({
        case: { has_take: true, take_updated_at: "2026-12-09T23:36:25Z", title: "Dark mode off" },
        replay: {
          batch_id: "b1",
          status: "done",
          current: true,
          run: { id: "run1", status: "done", outcome: "pass", duration_ms: 14000 },
        },
        proposal: {
          feature: null,
          safe_for_prod: true,
          safe_reason: { code: "read_only", args: {} },
          production_envs: [],
          other_envs: [],
          collections: [],
        },
        can_save: { allowed: true, code: "ok" },
      }),
    );
    routes.set("/evidence/cases/k1/page", {
      case: { id: "k1", title: "Dark mode off" },
      steps: [],
    });
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "idle", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    host.querySelector<HTMLButtonElement>("[data-save-go]")?.click();
    await settle();
    expect(calls.post.at(-1)?.path).toBe("/evidence/recordings/r1/save");
    expect(host.querySelector(".tnc-done-title")?.textContent).toBe("EV-6 is in the library");
    expect(host.querySelector(".tnc-done .tnc-note")?.textContent).toBe("Runs on the next deploy.");
    expect(host.querySelector("[data-save-go]")).toBeNull();
    expect(calls.disabled).toEqual([true]);
  });

  it("opens no live stream for a saved recording and says so", async () => {
    routes.set(
      "/evidence/recordings/r1",
      recording({
        recording: { status: "saved" },
        case: { key: "EV-6", state: "library", has_take: true },
      }),
    );
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "idle", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    expect(calls.es).toHaveLength(0);
    expect(host.querySelector(".tnc-vp-msg")?.textContent).toBe(
      "This recording is over: the agent no longer has a browser open.",
    );
    expect(host.querySelector(".tnc-done-title")?.textContent).toBe("EV-6 is in the library");
    // The agent can no longer save anything: the chat is read-only.
    expect(calls.disabled).toEqual([true]);
  });

  it("says a case archived since is archived, not in the library", async () => {
    routes.set(
      "/evidence/recordings/r1",
      recording({
        recording: { status: "saved" },
        case: { key: "EV-9", state: "archived", has_take: true },
      }),
    );
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "idle", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    expect(host.querySelector(".tnc-done-title")?.textContent).toBe("EV-9 is archived");
    expect(host.querySelector(".tnc-done-actions")?.textContent).toContain("See the case");
    expect(host.textContent).not.toContain("is in the library");
  });

  it("shows the replay's poster as the last screen of a reopened saved recording", async () => {
    routes.set(
      "/evidence/recordings/r1",
      recording({
        recording: { status: "saved" },
        case: { key: "EV-6", state: "library", has_take: true },
        replay: {
          batch_id: "b1",
          status: "done",
          current: true,
          run: {
            id: "run1",
            status: "done",
            outcome: "pass",
            duration_ms: 14000,
            poster_id: "pst1",
          },
        },
      }),
    );
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "idle", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    expect(host.querySelector<HTMLImageElement>('[data-live="img"]')?.src).toContain(
      "/evidence/artifacts/pst1",
    );
    expect(host.querySelector<HTMLElement>('[data-live="screen"]')?.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>(".tnc-vp-msg")?.hidden).toBe(true);
  });

  it("names the replay and the report in the bar once the take passed, without Pausar", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    const m = view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".tnc-bar-text")?.textContent ?? "";
    calls.es[0].emit("take", { state: "started", title: "Portada" });
    calls.es[0].emit("step_start", {
      index: 2,
      kind: "verify",
      label: "El enlace lleva a iana.org",
      in_take: true,
    });
    expect(bar()).toBe("El enlace lleva a iana.org");
    calls.es[0].emit("take", { state: "finished" });
    expect(bar()).toBe("Working");
    routes.set(
      "/evidence/recordings/r1",
      recording({
        case: { has_take: true, take_updated_at: "2026-12-09T23:36:25Z" },
        replay: {
          batch_id: "b1",
          status: "done",
          current: true,
          run: { id: "run1", status: "done", outcome: "pass", duration_ms: 12000 },
        },
      }),
    );
    m.refresh?.();
    await settle();
    expect(bar()).toBe("Passed without the agent in 12 s. The agent is writing its summary.");
    expect(host.querySelector('[data-bar="pause"]')).toBeNull();
  });

  it("reopens a paused recording paused, with Seguir", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1/messages", [
      { id: "m1", role: "user", text: "Probá la portada", created_at: "" },
      {
        id: "m2",
        role: "assistant",
        text: "You stopped the turn.",
        created_at: "",
        metadata: { error: "true", canceled: "true" },
      },
    ]);
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "idle", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    expect(calls.get).toContain("/chats/c1/messages?limit=1");
    expect(host.querySelector(".tnc-bar-text")?.textContent).toBe("Paused");
    expect(host.querySelector('[data-bar="resume"]')).not.toBeNull();
    expect(calls.disabled).toEqual([]);
  });

  it("fits the panels above the page's bottom padding", async () => {
    document.body.innerHTML = '<main style="padding-bottom: 48px"><div id="host"></div></main>';
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    const grid = host.querySelector<HTMLElement>(".tnc-grid");
    expect(grid?.style.getPropertyValue("--tnc-fit")).toBe(`${window.innerHeight - 48}px`);
  });

  it("leaves a collection without an environment out of the save line and says why in the picker", async () => {
    const staging = { id: "e1", label: "Staging", kind: "project", is_production: false };
    const collection = (o: Record<string, unknown>) => ({
      mode: "pick",
      schedule: "",
      schedule_tz: "",
      schedule_preset: null,
      next_run_at: null,
      checked: true,
      locked: false,
      ...o,
    });
    routes.set(
      "/evidence/recordings/r1",
      recording({
        case: { has_take: true, take_updated_at: "2026-12-09T23:36:25Z" },
        replay: {
          batch_id: "b1",
          status: "done",
          current: true,
          run: { id: "run1", status: "done", outcome: "pass", duration_ms: 14000 },
        },
        proposal: {
          feature: { id: "f1", name: "Portada" },
          safe_for_prod: true,
          safe_reason: { code: "read_only", args: {} },
          production_envs: [],
          other_envs: [],
          collections: [
            collection({
              id: "n",
              name: "Completa de noche",
              mode: "all",
              trigger: "schedule",
              schedule_preset: { days: "daily", time: "03:00" },
              environments: [],
              locked: true,
            }),
            collection({ id: "d", name: "Humo", trigger: "deploy", environments: [staging] }),
            collection({ id: "m", name: "Regression", trigger: "manual", environments: [staging] }),
          ],
        },
        can_save: { allowed: true, code: "ok" },
      }),
    );
    routes.set("/evidence/cases/k1/page", { case: { id: "k1", title: "Portada" }, steps: [] });
    routes.set("/evidence/projects/p1/features", { features: [] });
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "idle", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    expect(host.querySelector("[data-save-when]")?.textContent).toBe(
      "after every deploy and when you run Regression",
    );
    host.querySelector<HTMLElement>("[data-save-when]")?.click();
    const hints = [...document.querySelectorAll(".nselect-item-hint")].map((e) => e.textContent);
    expect(hints).toEqual(["no environment, never runs", "after every deploy", "when you run it"]);
    host.querySelector<HTMLElement>("[data-save-feature]")?.click();
    await settle();
    const search = document.querySelector<HTMLInputElement>("input.nselect-input");
    expect(search?.placeholder).toBe("Search or create a feature");
    // Wide enough for the placeholder, not as narrow as the feature's name it opens from.
    expect(search?.closest(".nselect")?.classList.contains("nselect-md")).toBe(true);
  });

  it("separates the title, the env and the time of an unfinished case with drawn dots", async () => {
    routes.set("/evidence/recordings?", {
      recordings: [
        {
          id: "r1",
          chat_id: "c1",
          case: { id: "k1", key: "D-1", title: 'La portada muestra "Calcular propina"' },
          environment: { id: "e1", label: "E2E example", kind: "project", is_production: false },
          account_label: "",
          created_at: "2026-12-09T21:57:00Z",
        },
      ],
    });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new"));
    await settle();
    const meta = host.querySelector(".tnc-open-meta");
    expect(meta?.classList.contains("tp-meta")).toBe(true);
    const parts = [...(meta?.children ?? [])].map((e) => e.textContent);
    expect(parts[0]).toBe("E2E example");
    expect(parts).toHaveLength(2);
    expect(host.querySelector(".tnc-open-text")?.textContent).not.toContain("·");
  });

  it("says the case is gone when the recording is not there", async () => {
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:missing"));
    await settle();
    expect(host.textContent).toContain("This case is gone");
  });
});

describe("pollWanted", () => {
  const rec = (replay: RecordingView["replay"]) => ({ replay }) as RecordingView;
  const pending = { batch_id: "b2", status: "queued", run: null, current: true } as const;
  const old = { batch_id: "b1", status: "done", run: null, current: true } as const;

  it("polls while the replay is queued or running", () => {
    expect(pollWanted(rec(pending), false, null)).toBe(true);
  });

  it("after a take finished, polls while the turn runs until a new replay shows up", () => {
    expect(pollWanted(rec(null), true, "")).toBe(true);
    expect(pollWanted(rec(old), true, "b1")).toBe(true);
    expect(pollWanted(rec({ ...old, batch_id: "b2" }), true, "b1")).toBe(false);
    expect(pollWanted(rec(old), false, "b1")).toBe(false);
    expect(pollWanted(rec(old), true, null)).toBe(false);
  });
});

describe("barState", () => {
  const passed = (batch: string) =>
    ({
      replay: {
        batch_id: batch,
        status: "done",
        current: true,
        run: { outcome: "pass", duration_ms: 12000 },
      },
    }) as RecordingView;
  const base = { running: true, paused: false, activity: "" };

  it("says the agent writes its report once the take of this turn passed on its own", () => {
    expect(barState({ ...base, rec: passed("b2"), awaiting: "b1" })).toEqual({
      kind: "reporting",
      seconds: 12,
    });
    expect(barState({ ...base, rec: passed("b1"), awaiting: "" })).toEqual({
      kind: "reporting",
      seconds: 12,
    });
  });

  it("keeps Pausar while the replay from before the take is still the one named, or after a new action", () => {
    expect(barState({ ...base, rec: passed("b1"), awaiting: "b1" }).kind).toBe("working");
    expect(barState({ ...base, rec: passed("b1"), awaiting: null }).kind).toBe("working");
    expect(
      barState({ ...base, rec: passed("b2"), awaiting: "b1", activity: "Clicks Calcular" }),
    ).toEqual({ kind: "working", text: "Clicks Calcular" });
  });
});

describe("fitHeight", () => {
  it("leaves the page's bottom padding under the panels, and at least the gap", () => {
    expect(fitHeight(768, 184, 48)).toBe(536);
    expect(fitHeight(768, 184, 0)).toBe(572);
  });
});

describe("pausedFrom", () => {
  it("reads a pause from a canceled last turn", () => {
    const m = (role: string, metadata?: Record<string, string>) => ({
      id: "m",
      role,
      text: "",
      created_at: "",
      metadata,
    });
    expect(pausedFrom([m("assistant", { error: "true", canceled: "true" })])).toBe(true);
    expect(pausedFrom([m("assistant", { error: "true" })])).toBe(false);
    expect(pausedFrom([m("user")])).toBe(false);
    expect(pausedFrom([])).toBe(false);
    expect(pausedFrom({ id: "c1" })).toBe(false);
  });
});

describe("taskRef", () => {
  it("names a task by the ticket key its title starts with, else by its title, else by six characters of its id", () => {
    expect(taskRef("19c9db00aabbccdd", "SHOP-9001: Modo oscuro")).toEqual({
      text: "SHOP-9001",
      titled: false,
    });
    expect(taskRef("19c9db00aabbccdd", "E2E: candidatos de Pruebas")).toEqual({
      text: "E2E: candidatos de Pruebas",
      titled: true,
    });
    expect(taskRef("19c9db00aabbccdd")).toEqual({ text: "19c9db", titled: false });
    const long = taskRef("19c9db00aabbccdd", "x".repeat(80));
    expect(long.text).toHaveLength(60);
    expect(long.text.endsWith("…")).toBe(true);
  });

  it("quotes a title in the from line and leaves a key bare", () => {
    expect(fromLine("TC-4", taskRef("19c9db00aabbccdd", "E2E: candidatos"))).toBe(
      "From TC-4 of “E2E: candidatos”.",
    );
    expect(fromLine("TC-4", taskRef("19c9db00aabbccdd", "SHOP-9001: Modo oscuro"))).toBe(
      "From TC-4 of SHOP-9001.",
    );
  });
});

function recording(
  o: {
    recording?: Partial<RecordingView["recording"]>;
    case?: Partial<RecordingView["case"]>;
    replay?: unknown;
    proposal?: unknown;
    can_save?: RecordingView["can_save"];
  } = {},
): RecordingView {
  return {
    recording: {
      id: "r1",
      status: "open",
      mode: "new",
      chat_id: "c1",
      environment: { id: "e1", label: "Staging", kind: "project", is_production: false },
      account_label: "QA",
      created_by: "ana",
      created_at: "",
      ...o.recording,
    },
    case: {
      id: "k1",
      key: "D-1",
      title: "",
      state: "draft",
      has_take: false,
      take_updated_at: null,
      source_test_case_id: "",
      ...o.case,
    },
    replay: o.replay ?? null,
    proposal: o.proposal ?? null,
    can_save: o.can_save ?? { allowed: false, code: "replay_pending" },
  } as RecordingView;
}

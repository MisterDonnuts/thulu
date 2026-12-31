// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  late: false,
  within: "",
  get: [] as string[],
  post: [] as Array<{ path: string; body: unknown }>,
  put: [] as Array<{ path: string; body: unknown }>,
  sent: [] as string[],
  conv: [] as unknown[],
  disabled: [] as boolean[],
  es: [] as FakeES[],
  chat: null as ((f: { type: string; data: unknown }) => void) | null,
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
      put: vi.fn((path: string, body: unknown) => {
        calls.put.push({ path, body });
        return Promise.resolve({ executor: body, clicks: "" });
      }),
      post: vi.fn((path: string, body: unknown) => {
        calls.post.push({ path, body });
        if (path.endsWith("/browser/point"))
          return Promise.resolve({
            element: {
              name: "Speed",
              role: "button",
              within: calls.within,
              box: { x: 100, y: 80, width: 50, height: 20 },
            },
          });
        if (path.endsWith("/browser/answer") && calls.late)
          return Promise.reject(new ApiError(409, "late"));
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
    sendText(text: string) {
      calls.sent.push(text);
      return Promise.resolve(true);
    }
    revealed = vi.fn();
    setDisabled(disabled: boolean) {
      calls.disabled.push(disabled);
    }
    destroy = vi.fn();
  },
}));

vi.mock("../events", () => ({
  CHAT_TOPIC: "chat",
  events: {
    subscribe: (_topic: string, fn: (f: { type: string; data: unknown }) => void) => {
      calls.chat = fn;
      return () => undefined;
    },
  },
}));

import type { TestsCtx } from "../tests/context";
import { parseRoute } from "../tests/router";
import { view } from "../tests/views/new";
import type { Credential } from "./crew";
import { bindExecutor } from "./crew-picker";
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
  mounted.push(ctl);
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

const executors = {
  credentials: [
    {
      engine: "claude-code",
      engine_label: "Claude Code",
      profile: "",
      name: "",
      kind: "subscription",
      own: true,
      default: true,
      ready: true,
      models: ["sonnet", "haiku"],
      suggested_model: "sonnet",
      lists_models: false,
    },
    {
      engine: "codex",
      engine_label: "Codex",
      profile: "p-codex",
      name: "Team key",
      kind: "api_key",
      own: false,
      default: true,
      ready: true,
      models: ["gpt-5.4-mini"],
      suggested_model: "gpt-5.4-mini",
      lists_models: true,
    },
  ],
  decision: [{ provider: "jev", label: "Jev", ready: true }],
};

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

const mounted: AbortController[] = [];
afterEach(() => {
  for (const ctl of mounted.splice(0)) ctl.abort();
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
});

beforeEach(() => {
  calls.get.length = 0;
  calls.post.length = 0;
  calls.put.length = 0;
  calls.sent.length = 0;
  calls.late = false;
  calls.within = "";
  localStorage.clear();
  calls.conv.length = 0;
  calls.disabled.length = 0;
  calls.es.length = 0;
  routes.clear();
  routes.set("/evidence/environments", { environments: [env] });
  routes.set("/evidence/projects/p1/account-requests", { requests: [], credentials_url: "" });
  routes.set("/evidence/recording-agents", {
    agents: [
      {
        type: "tester",
        name: "Tester",
        browser: true,
        ready: true,
        tester: true,
        engine_label: "Claude Code",
        model: "opus",
        executor: { kind: "same" },
      },
      { type: "shop", name: "Shop", browser: true, ready: true, tester: true, executor: {} },
    ],
    auto: "tester",
  });
  routes.set("/evidence/executors", executors);
  routes.set("/me/preferences", { preferences: {} });
  routes.set("/evidence/recordings?", { recordings: [] });
  vi.stubGlobal("EventSource", ES);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  Element.prototype.scrollIntoView = () => undefined;
  document.body.innerHTML = '<div id="host"></div>';
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("New case view", () => {
  it("mounts the pre-screen on #new", async () => {
    const host = document.getElementById("host") as HTMLElement;
    const m = view.mount(host, ctxFor("#new"));
    await settle();
    expect(view.wide).toBe(true);
    expect(host.querySelector("h1")?.textContent).toBe("What shall we test?");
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
    expect(host.querySelector(".page-sub")?.textContent).toBe("From TC-8 of “Modo oscuro”.");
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
    expect(host.querySelector<HTMLTextAreaElement>("[data-name]")?.value).toBe("Dark mode off");
    expect(host.querySelector('[data-entry^="s"] .run-step-label')?.textContent).toBe(
      "Open the app",
    );
    calls.es[0].emit("unavailable", { code: "old_browser", message: "" });
    expect(host.querySelector(".browser-msg")?.textContent).toContain("predates the live view");
  });

  it("draws a step's label in the bar inside a take, and an unfinished check under Passes if", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".talk-line")?.textContent ?? "";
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
    const steps = [...host.querySelectorAll('[data-entry^="s"] .run-step-label')].map(
      (e) => e.textContent,
    );
    expect(steps).toEqual(["Abro la portada"]);
    expect(
      host.querySelector('[data-entry="now"][data-state="doing"] .run-step-label')?.textContent,
    ).toBe("Dice Example Domain");
  });

  it("stops naming a step in the bar once it landed: checked, done or failed", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".talk-line")?.textContent ?? "";
    calls.es[0].emit("take", { state: "started", title: "Portada" });
    calls.es[0].emit("step_start", {
      index: 2,
      kind: "verify",
      label: "Dice Example Domain",
      in_take: true,
    });
    expect(bar()).toBe("Dice Example Domain");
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

  it("paints the done state after Save and keeps it", async () => {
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
    expect(host.querySelector(".tnc-done .page-title")?.textContent).toBe("EV-6 is in the library");
    expect(host.querySelector(".tnc-done .page-sub")?.textContent).toBe("Runs on the next deploy.");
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
    expect(host.querySelector(".browser-msg")?.textContent).toBe(
      "This recording is over: the agent no longer has a browser open.",
    );
    expect(host.querySelector(".tnc-done .page-title")?.textContent).toBe("EV-6 is in the library");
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
    expect(host.querySelector(".tnc-done .page-title")?.textContent).toBe("EV-9 is archived");
    expect(host.querySelector(".tnc-done .page-head-actions")?.textContent).toContain(
      "See the case",
    );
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
    expect(host.querySelector<HTMLImageElement>(".browser-img")?.src).toContain(
      "/evidence/artifacts/pst1",
    );
    expect(host.querySelector<HTMLElement>(".browser-screen")?.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>(".browser-msg")?.hidden).toBe(true);
  });

  it("names the replay and the report in the bar once the take passed, without Pause", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    const m = view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".talk-line")?.textContent ?? "";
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

  it("follows the browser of the run without the agent, step by step, then keeps its last picture", async () => {
    const replay = (status: string) =>
      recording({
        case: { has_take: true, take_updated_at: "2026-12-09T23:36:25Z" },
        replay: { batch_id: "b1", status, current: true, run: null },
      });
    routes.set("/evidence/recordings/r1", replay("queued"));
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    const m = view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".talk-line")?.textContent ?? "";
    const img = () => host.querySelector<HTMLImageElement>(".browser-img")?.src ?? "";
    const run = calls.es.find((e) => e.url.endsWith("/evidence/batches/b1/live")) as FakeES;
    expect(bar()).toBe("Opening a clean browser to run the case without the agent");
    run.emit("film", { state: "started", total: 18 });
    run.emit("film_step", { index: 7, total: 18, label: "I pause it" });
    expect(bar()).toBe("Running the case without the agent · step 7 of 18: I pause it");
    run.emit("frame", "REPL");
    calls.es[0].emit("frame", "AGNT");
    expect(img()).toContain("REPL");
    routes.set("/evidence/recordings/r1", replay("done"));
    m.refresh?.();
    await settle();
    expect(run.readyState).toBe(2);
    expect(img()).toContain("REPL");
    calls.es[0].emit("frame", "AGNT");
    expect(img()).toContain("AGNT");
  });

  it("says the agent tests the corrected case, with the step it is on", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".talk-line")?.textContent ?? "";
    calls.es[0].emit("film", { state: "started", total: 18 });
    expect(bar()).toBe("Testing the corrected case in a clean browser");
    calls.es[0].emit("film_step", { index: 2, total: 18, label: "I open Songs" });
    expect(bar()).toBe(
      "Testing the corrected case in a clean browser · step 2 of 18: I open Songs",
    );
    calls.es[0].emit("film", { state: "ended" });
    expect(bar()).toBe("Working");
  });

  it("reopens a paused recording paused, with Continue", async () => {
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
    expect(host.querySelector(".talk-line")?.textContent).toBe("Paused");
    expect(host.querySelector('[data-bar="resume"]')).not.toBeNull();
    expect(calls.disabled).toEqual([]);
  });

  it("shows at once that it is stopping, and Continue when the turn ended", async () => {
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    const bar = () => host.querySelector(".talk-line")?.textContent;
    host.querySelector<HTMLElement>('[data-bar="pause"]')?.click();
    expect(bar()).toBe("Stopping…");
    expect(host.querySelector<HTMLElement>(".browser")?.dataset.hand).toBe("pausing");
    expect(host.querySelector('[data-hold] [aria-busy="true"]')).not.toBeNull();
    await settle();
    calls.es[0].emit("step_start", { label: "I open Songs", index: 2, in_take: true });
    expect(bar()).toBe("Stopping…");
    expect(calls.post.filter((p) => JSON.stringify(p).includes("/turn/cancel"))).toHaveLength(1);
  });

  it("fits the panels above the page's bottom padding", async () => {
    document.body.innerHTML = '<main style="padding-bottom: 48px"><div id="host"></div></main>';
    routes.set("/evidence/recordings/r1", recording());
    routes.set("/chats/c1", { id: "c1", agent_type: "tester", status: "running", updated_at: "" });
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:r1"));
    await settle();
    const grid = host.querySelector<HTMLElement>(".tnc-rec");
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
    expect(search?.closest(".nselect")?.classList.contains("nselect-md")).toBe(true);
  });

  it("offers to go on with an unfinished case, and to discard it", async () => {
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
    const row = host.querySelector('[data-rec="r1"]');
    expect(row?.querySelector(".row-title")?.textContent).toBe(
      'Go on with “La portada muestra "Calcular propina"”',
    );
    expect(row?.querySelector(".row-aside")?.textContent).toContain("E2E example");
    expect(row?.querySelector("a")?.getAttribute("href")).toContain("#new:r1");
    expect(row?.querySelector("[data-discard]")).not.toBeNull();
  });

  it("says the case is gone when the recording is not there", async () => {
    const host = document.getElementById("host") as HTMLElement;
    view.mount(host, ctxFor("#new:missing"));
    await settle();
    expect(host.textContent).toContain("This case is gone");
  });
});

describe("who records", () => {
  const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel) as T;
  const submit = () =>
    $("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

  it("starts with the project's last crew and sends what is picked", async () => {
    routes.set("/me/preferences", {
      preferences: {
        "tests.crew": {
          recent: [
            { project: "p1", agent: "Shop", executor: { kind: "decision", provider: "jev" } },
          ],
        },
      },
    });
    view.mount($("#host"), ctxFor("#new"));
    await settle();
    expect($("[data-crew-open]").getAttribute("aria-label")).toBe("Who tests: Shop, Jev clicks");
    $("[data-crew-open]").click();
    $('[data-tester="Tester"]').click();
    await settle();
    expect(calls.get).toContain("/evidence/executors?agent=Tester");
    $('[data-exec="model"]').click();
    expect($("[data-model]:checked").dataset.model).toBe("sonnet");
    $('[data-model="gpt-5.4-mini"]').click();
    $<HTMLTextAreaElement>("#tnc-what").value = "Play keeps the speed";
    submit();
    await settle();
    const crew = {
      agent: "Tester",
      executor: { kind: "model", engine: "codex", model: "gpt-5.4-mini", profile: "p-codex" },
    };
    expect(calls.post[0]?.body).toMatchObject(crew);
    expect(calls.put[0]).toEqual({
      path: "/me/preferences/tests.crew",
      body: { recent: [{ project: "p1", ...crew }] },
    });
  });

  it("goes back to what it was when a pick is not taken, and Enter does not send the form", async () => {
    view.mount($("#host"), ctxFor("#new"));
    await settle();
    $("[data-crew-open]").click();
    const model = $<HTMLInputElement>('[data-exec="model"]');
    model.checked = true;
    model.dispatchEvent(new Event("change", { bubbles: true }));
    expect($<HTMLInputElement>('[data-exec="model"]').checked).toBe(true);
    const own = $<HTMLInputElement>("[data-own-model]");
    own.value = "";
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    own.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(calls.post).toEqual([]);
  });

  it("picks a typed model once, though the field changes when the panel is drawn again", () => {
    const root = $("#host");
    root.innerHTML = '<input data-own-model="claude|p1" value="opus">';
    const input = $<HTMLInputElement>("input");
    const credential = { engine: "claude", profile: "p1" } as Credential;
    const pick = vi.fn(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    const stop = new AbortController();
    bindExecutor(
      root,
      {
        executor: () => ({}),
        choices: () => ({ credentials: [credential], decision: [] }),
        pick,
      },
      stop.signal,
    );
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(pick).toHaveBeenCalledTimes(1);
    stop.abort();
  });

  it("says why a crew cannot start and holds the button", async () => {
    routes.set("/evidence/executors", {
      credentials: [],
      decision: [{ provider: "jev", label: "Jev", ready: false, reason: "Jev has no key here." }],
    });
    routes.set("/me/preferences", {
      preferences: {
        "tests.crew": {
          recent: [{ project: "p1", agent: "Shop", executor: { kind: "decision" } }],
        },
      },
    });
    view.mount($("#host"), ctxFor("#new"));
    await settle();
    expect($("[data-agent-note]").textContent).toBe("Jev has no key here.");
    expect($<HTMLButtonElement>("#tnc-start").disabled).toBe(true);
    $("[data-crew-open]").click();
    $('[data-exec="same"]').click();
    expect($<HTMLButtonElement>("#tnc-start").disabled).toBe(false);
  });
});

describe("the bar while recording", () => {
  const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel) as T;
  const click = { in_take: true, kind: "click" };
  const choices = [
    { id: "e7", name: "Play episode", box: { x: 10, y: 10, width: 20, height: 20 } },
    { id: "e9", name: "Play show", box: { x: 60, y: 10, width: 20, height: 20 } },
  ];

  async function open(executor: object = { kind: "decision", provider: "jev" }): Promise<FakeES> {
    routes.set("/evidence/recordings/r1", recording({ recording: { executor, tester: "Shop" } }));
    routes.set("/chats/c1", { id: "c1", agent_type: "shop", status: "running", updated_at: "" });
    view.mount($("#host"), ctxFor("#new:r1"));
    await settle();
    calls.es[0].emit("session", {
      state: "attached",
      url: "https://app.test/",
      viewport: { width: 200, height: 100 },
    });
    calls.es[0].emit("frame", "AGNT");
    calls.es[0].emit("take", { state: "started" });
    calls.es[0].emit("drive", { state: "started" });
    return calls.es[0];
  }

  function say(text: string): void {
    const input = $<HTMLInputElement>("[data-say]");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    $("[data-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  }

  it("names who clicks, and answers a doubt with a numbered element", async () => {
    const es = await open();
    expect($(".talk-who").textContent).toBe("Jev clicks");
    es.emit("drive", { state: "paused", kind: "help", choices });
    expect($(".talk-line").textContent).toBe("Which one do I click?");
    expect($(".talk-who").textContent).toBe("If you don't pick, Shop decides");
    expect(document.querySelectorAll(".browser-pick")).toHaveLength(2);
    $('.browser-picks [data-pick="e9"]').click();
    await settle();
    expect(calls.post.at(-1)).toEqual({ path: "/chats/c1/browser/answer", body: { pick: "e9" } });
    es.emit("drive", { state: "resumed", kind: "help", by: "person" });
    expect(document.querySelectorAll(".browser-pick")).toHaveLength(0);
  });

  it("answers a doubt in words, or tells the tester when the doubt is settled already", async () => {
    const es = await open();
    es.emit("drive", { state: "paused", kind: "help", choices });
    say("the one of the episode");
    await settle();
    expect(calls.post.at(-1)?.body).toEqual({ hint: "the one of the episode" });
    expect(calls.sent).toEqual([]);
    calls.late = true;
    say("the second one");
    await settle();
    expect(calls.sent).toEqual(["the second one"]);
  });

  it("points at an element and sends what should happen with it", async () => {
    await open();
    $("[data-point]").click();
    const img = $<HTMLImageElement>(".browser-img");
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200 }) as DOMRect;
    img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 250, clientY: 180 }));
    await settle();
    expect(calls.post.at(-1)).toEqual({ path: "/chats/c1/browser/point", body: { x: 125, y: 90 } });
    expect($("[data-ref]").hidden).toBe(false);
    say("has to say 1.5x");
    await settle();
    expect(calls.sent).toEqual(["About “Speed”: has to say 1.5x"]);
  });

  describe("pointing", () => {
    const turn = (type: string) => calls.chat?.({ type, data: { chat_id: "c1" } });
    const bar = () => $(".talk-line").textContent;
    const posts = (end: string) => calls.post.filter((p) => p.path.endsWith(end));
    const esc = () =>
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    async function pick(): Promise<void> {
      const img = $<HTMLImageElement>(".browser-img");
      img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200 }) as DOMRect;
      img.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 250, clientY: 180 }));
      await settle();
    }

    it("pauses the recording, and the message makes it go on", async () => {
      await open();
      $("[data-point]").click();
      expect(posts("/turn/cancel")).toHaveLength(1);
      expect(bar()).toBe("Click something on the page");
      expect($(".talk-who").textContent).toBe("The recording waits");
      turn("turn_failed");
      await pick();
      expect(bar()).toBe("Paused");
      say("has to say 1.5x");
      await settle();
      expect(calls.sent).toEqual(["About “Speed”: has to say 1.5x"]);
      expect(posts("/messages")).toHaveLength(0);
    });

    it("says which one it is when several share the name", async () => {
      calls.within = "First song";
      await open();
      $("[data-point]").click();
      await pick();
      expect($("[data-ref]").textContent).toContain("Speed · First song");
      say("tap this one");
      await settle();
      expect(calls.sent).toEqual(["About “Speed”, in “First song”: tap this one"]);
    });

    it("says the message waits when it is sent before the recording stopped", async () => {
      await open();
      $("[data-point]").click();
      await pick();
      say("has to say 1.5x");
      await settle();
      expect(bar()).toBe("Stopping…");
      expect($(".talk-who").textContent).toBe("Your message goes out as soon as it stops");
      turn("turn_failed");
      expect(document.querySelector('[data-bar="resume"]')).toBeNull();
      turn("turn_started");
      expect(document.querySelector('[data-bar="pause"]')).not.toBeNull();
    });

    it("goes on by itself when the person lets go without writing", async () => {
      await open();
      $("[data-point]").click();
      turn("turn_failed");
      esc();
      await settle();
      expect(posts("/messages").map((p) => p.body)).toEqual([
        { text: "Continue from where you were.", mode: "queue" },
      ]);
    });

    it("stays paused when it was the person who had paused it", async () => {
      await open();
      $('[data-bar="pause"]').click();
      turn("turn_failed");
      $("[data-point]").click();
      esc();
      await settle();
      expect(posts("/turn/cancel")).toHaveLength(1);
      expect(posts("/messages")).toHaveLength(0);
      expect(bar()).toBe("Paused");
    });

    it("does not offer Continue when the turn had ended by itself", async () => {
      await open();
      $("[data-point]").click();
      turn("turn_finished");
      esc();
      await settle();
      expect(posts("/messages")).toHaveLength(0);
      expect(document.querySelector('[data-bar="resume"]')).toBeNull();
    });
  });

  it("switches who clicks halfway", async () => {
    await open();
    $("[data-duo]").click();
    await settle();
    expect(document.querySelector("[data-tester]")).toBeNull();
    $('[data-exec="same"]').click();
    await settle();
    expect(calls.put).toEqual([{ path: "/evidence/recordings/r1/executor", body: {} }]);
    expect($(".mascot-helper").hidden).toBe(true);
    expect($(".talk-who").textContent).toBe("Shop");
  });

  it("looks back at a step and asks to record again from it", async () => {
    const es = await open();
    es.emit("step", { index: 1, label: "Open the show", ...click });
    $('[data-trail] [data-entry="s1"]').click();
    expect($(".talk-line").textContent).toBe("Open the show");
    expect($(".browser-peek").hidden).toBe(false);
    $('[data-edit="redo"]').click();
    await settle();
    expect(calls.sent).toEqual(["Record again from the step “Open the show”."]);
    expect($(".browser-peek").hidden).toBe(true);
  });

  it("counts who made each action once the tester answered one", async () => {
    const es = await open();
    es.emit("step", { index: 1, label: "Open the show", ...click });
    es.emit("drive", { state: "paused", kind: "help", choices });
    es.emit("drive", { state: "resumed", kind: "help", by: "tester" });
    es.emit("step", { index: 2, label: "Play", ...click });
    es.emit("step", { index: 3, label: "Pause", ...click });
    expect($("[data-tally]").textContent).toBe(
      "Of 3 actions, 2 by the executor and 1 by the tester.",
    );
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

  it("keeps Pause while the replay from before the take is still the one named, or after a new action", () => {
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

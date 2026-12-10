// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as TestsApi from "../../tests-api";

vi.mock("../../tests-api", async (orig) => ({
  ...(await orig<typeof TestsApi>()),
  listEnvironments: vi.fn(),
}));
vi.mock("../../api", () => ({
  api: { get: vi.fn(() => Promise.reject(new Error("no list"))), post: vi.fn() },
}));

const testsApi = await import("../../tests-api");
const { casePage, environment } = await import("../fixtures.test");
const { closeTopModal } = await import("../../modal");
const { openRecordModal } = await import("./record-modal");

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 20));
};

// The markup tests.astro renders for #record-modal, reduced to the ids the module reads.
const MARKUP = `
  <button id="opener">Regrabar con el agente</button>
  <div id="record-modal" class="overlay" role="presentation">
    <div class="modal" role="dialog" aria-modal="true" tabindex="-1">
      <h3 id="record-modal-title"></h3>
      <p id="rec-lead"></p>
      <div id="rec-envs"></div>
      <select id="rec-agent"><option value=""></option></select>
      <p id="rec-agent-note" hidden></p>
      <p id="rec-error" class="form-error" hidden></p>
      <button data-modal-close>Cancelar</button>
      <button id="rec-start">Empezar a grabar</button>
    </div>
  </div>`;

function ctxWith(signal: AbortSignal) {
  return {
    signal,
    projectId: "p1",
    canAdmin: false,
    toast: vi.fn(),
  } as never;
}

describe("record dialog", () => {
  let deferEnvs: (v: { environments: Array<ReturnType<typeof environment>> }) => void = () =>
    undefined;

  beforeEach(() => {
    document.body.innerHTML = MARKUP;
    vi.mocked(testsApi.listEnvironments).mockImplementation(
      () =>
        new Promise((resolve) => {
          deferEnvs = resolve;
        }),
    );
  });

  afterEach(() => {
    vi.mocked(testsApi.listEnvironments).mockReset();
  });

  it("takes focus while Start is still disabled, so Esc closes it", async () => {
    const opener = document.getElementById("opener") as HTMLButtonElement;
    opener.focus();
    const ctl = new AbortController();
    openRecordModal(casePage().case, ctxWith(ctl.signal));
    await flush();
    const overlay = document.getElementById("record-modal") as HTMLElement;
    expect((document.getElementById("rec-start") as HTMLButtonElement).disabled).toBe(true);
    expect(overlay.contains(document.activeElement)).toBe(true);

    // Esc reaches the dialog through the app's single listener with the focused element.
    expect(closeTopModal(document.activeElement)).toBe(true);
    expect(overlay.classList.contains("open")).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it("hands focus to the picked environment once the list loads", async () => {
    const ctl = new AbortController();
    openRecordModal(casePage().case, ctxWith(ctl.signal));
    await flush();
    deferEnvs({ environments: [environment()] });
    await flush();
    const picked = document.querySelector<HTMLInputElement>('input[name="rec-env"]:checked');
    expect(picked).not.toBeNull();
    expect(document.activeElement).toBe(picked);
  });

  it("closes when the view that opened it unmounts (another case, Back)", async () => {
    const ctl = new AbortController();
    openRecordModal(casePage().case, ctxWith(ctl.signal));
    await flush();
    const overlay = document.getElementById("record-modal") as HTMLElement;
    expect(overlay.classList.contains("open")).toBe(true);
    ctl.abort();
    expect(overlay.classList.contains("open")).toBe(false);

    // The environments of the closed opening arrive late and leave the dialog alone.
    deferEnvs({ environments: [environment()] });
    await flush();
    expect(document.getElementById("rec-envs")?.innerHTML).toBe("");
  });

  it("an earlier view's unmount does not close a later opening", async () => {
    const first = new AbortController();
    openRecordModal(casePage().case, ctxWith(first.signal));
    await flush();
    closeTopModal(document.activeElement);
    const second = new AbortController();
    openRecordModal(casePage().case, ctxWith(second.signal));
    await flush();
    first.abort();
    expect(document.getElementById("record-modal")?.classList.contains("open")).toBe(true);
  });
});

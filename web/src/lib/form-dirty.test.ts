// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const confirmDiscard = vi.hoisted(() => vi.fn());
vi.mock("./leave-guard", () => ({ confirmDiscard }));
import { askBeforeClose, watchForm } from "./form-dirty";

const host = () => document.getElementById("f") as HTMLFormElement;
const box = (id: string) => document.getElementById(id) as HTMLInputElement;
function type(id: string, value: string): void {
  box(id).focus();
  box(id).value = value;
  box(id).dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  document.body.innerHTML = `<form id="f"><input id="a" value="1"><select id="s"></select>
    <input type="checkbox" id="c"><input id="q" data-no-dirty></form>`;
});

describe("watchForm", () => {
  it("counts what a person changed until it is undone or saved", () => {
    const w = watchForm(host());
    type("a", "2");
    expect(w.dirty()).toBe(true);
    type("a", "1");
    expect(w.dirty()).toBe(false);
    type("a", "3");
    w.mark();
    expect(w.dirty()).toBe(false);
    box("c").click();
    expect(w.dirty()).toBe(true);
  });

  it("ignores what a script fills and what is left out", () => {
    const w = watchForm(host());
    (document.getElementById("s") as HTMLSelectElement).innerHTML = `<option value="x">x</option>`;
    type("q", "find");
    expect(w.dirty()).toBe(false);
    type("a", "1");
    expect(w.dirty()).toBe(false);
  });
});

describe("askBeforeClose", () => {
  it("closes at once when nothing changed, and asks one time when something did", async () => {
    let answer: (ok: boolean) => void = vi.fn();
    confirmDiscard.mockImplementation(() => new Promise<boolean>((r) => (answer = r)));
    let dirty = false;
    const close = vi.fn();
    const ask = askBeforeClose(() => dirty, close);
    expect(ask()).toBe(true);
    dirty = true;
    expect([ask(), ask()]).toEqual([false, false]);
    expect(confirmDiscard).toHaveBeenCalledOnce();
    answer(true);
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  });
});

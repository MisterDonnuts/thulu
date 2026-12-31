// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { heldForm, repaintForms } from "./held-form";

const field = <T extends HTMLElement = HTMLInputElement>(id: string) =>
  document.getElementById(id) as T;

const paint = (runs: string, notes: string, auto = false) => {
  document.body.innerHTML =
    `<input id="runs" value="${runs}"><input id="auto" type="checkbox"${auto ? " checked" : ""}>` +
    `<textarea id="notes">${notes}</textarea>`;
};

const settings = heldForm(["runs", "auto"]);
const notes = heldForm(["notes"]);

beforeEach(() => {
  paint("40", "saved note");
  settings.settle();
  notes.settle();
});

describe("heldForm", () => {
  it("tells unsaved fields, a tick included", () => {
    expect(settings.changed()).toBe(false);
    field("auto").checked = true;
    expect(settings.changed()).toBe(true);
    field("auto").checked = false;
    expect(settings.changed()).toBe(false);
  });

  it("has nothing unsaved once the fields left the screen", () => {
    field("runs").value = "10";
    document.body.innerHTML = "";
    expect(settings.changed()).toBe(false);
  });
});

describe("repaintForms", () => {
  it("keeps the note being written when the settings beside it are saved", () => {
    field("runs").value = "10";
    field<HTMLTextAreaElement>("notes").value = "half a note";
    settings.settle();
    repaintForms([settings, notes], () => paint("10", "saved note"));
    expect(field<HTMLTextAreaElement>("notes").value).toBe("half a note");
    expect([settings.changed(), notes.changed()]).toEqual([false, true]);
  });

  it("shows the server's value where nothing was typed", () => {
    repaintForms([settings, notes], () => paint("25", "note from the agent", true));
    expect([field("runs").value, field("auto").checked]).toEqual(["25", true]);
    expect(field<HTMLTextAreaElement>("notes").value).toBe("note from the agent");
    expect([settings.changed(), notes.changed()]).toEqual([false, false]);
  });

  it("keeps what was typed while the save was under way", () => {
    field("runs").value = "10";
    const sent = settings.read();
    field("runs").value = "12";
    settings.settle(sent);
    repaintForms([settings, notes], () => paint("10", "saved note"));
    expect(field("runs").value).toBe("12");
    expect(settings.changed()).toBe(true);
  });
});

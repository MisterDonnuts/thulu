import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import {
  inputHTML,
  selectHTML,
  textareaHTML,
  type InputLook,
  type InputType,
} from "../lib/ui/control";
import Input from "./Input.astro";
import Select from "./Select.astro";
import Textarea from "./Textarea.astro";
import { normalize } from "./parity-normalize";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

const same = async (component: typeof Input, props: Record<string, unknown>, ts: string) =>
  expect(normalize(await container.renderToString(component, { props }))).toBe(normalize(ts));

describe("Input.astro and inputHTML()", () => {
  it("write the same markup", async () => {
    await same(Input, {}, inputHTML());
    await same(
      Input,
      { type: "password", mono: true, class: "x", id: "k", required: true, placeholder: 'a "b"' },
      inputHTML({
        type: "password",
        mono: true,
        cls: "x",
        attrs: { id: "k", required: true, placeholder: 'a "b"' },
      }),
    );
  });

  it("write a title edited in place", async () => {
    await same(
      Input,
      { look: "title", class: "x", id: "n" },
      inputHTML({ look: "title", cls: "x", attrs: { id: "n" } }),
    );
    expect(() => inputHTML({ look: "big" as InputLook })).toThrow("no look");
  });

  it("refuse the types other families draw", () => {
    for (const type of ["checkbox", "radio", "file", "date"])
      expect(() => inputHTML({ type: type as InputType })).toThrow("no type");
  });
});

describe("Select.astro and selectHTML()", () => {
  const options = [
    { value: "a", label: "A & B" },
    { value: "b", label: "B" },
    { value: "c", label: "C", disabled: true },
  ];

  it("write the same markup", async () => {
    await same(Select, { options }, selectHTML({ options }));
    await same(
      Select,
      { options, value: "b", size: "sm", class: "x", "aria-label": "Pick" },
      selectHTML({ options, value: "b", size: "sm", cls: "x", attrs: { "aria-label": "Pick" } }),
    );
    const grouped = [options[0], { group: "More <x>", options: options.slice(1) }];
    await same(
      Select,
      { options: grouped, value: "b" },
      selectHTML({ options: grouped, value: "b" }),
    );
  });
});

describe("Textarea.astro and textareaHTML()", () => {
  it("write the same markup", async () => {
    await same(Textarea, {}, textareaHTML());
    await same(
      Textarea,
      { value: "<b> & more", mono: true, class: "x", rows: 4 },
      textareaHTML({ value: "<b> & more", mono: true, cls: "x", attrs: { rows: 4 } }),
    );
  });

  it("write a code editor, spelling off unless asked", async () => {
    await same(Textarea, { code: true, id: "c" }, textareaHTML({ code: true, attrs: { id: "c" } }));
    expect(textareaHTML({ code: true })).toContain('spellcheck="false" class="textarea-code"');
    expect(textareaHTML({ code: true, attrs: { spellcheck: "true" } })).toContain(
      'spellcheck="true"',
    );
  });

  it("grow with what is typed", async () => {
    await same(Textarea, { grow: true, rows: 1 }, textareaHTML({ grow: true, attrs: { rows: 1 } }));
    expect(textareaHTML({ grow: true })).toContain('class="textarea-grow"');
  });

  it("write a title that grows, and refuse a look they do not know", async () => {
    await same(
      Textarea,
      { look: "title", grow: true, rows: 1 },
      textareaHTML({ look: "title", grow: true, attrs: { rows: 1 } }),
    );
    expect(() => textareaHTML({ look: "big" as "title" })).toThrow(/no look/);
  });

  it("keep a leading newline", () => {
    expect(textareaHTML({ value: "\na" })).toBe("<textarea>\n\na</textarea>");
  });
});

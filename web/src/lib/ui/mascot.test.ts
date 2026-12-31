// @vitest-environment jsdom
import { expect, it } from "vitest";

import { mascotButtonHTML, mascotLook, setMascotHelper, setMascotShut } from "./mascot";

it("shows who helps, looks where it is told and closes its eye", () => {
  const o = { label: "Who tests" };
  document.body.innerHTML = mascotButtonHTML(o);
  const helper = document.body.querySelector<HTMLElement>(".mascot-helper");
  setMascotHelper(document.body, "zap", "working");
  expect(helper?.hidden).toBe(false);
  expect(helper?.dataset.state).toBe("working");
  setMascotHelper(document.body, "");
  expect(helper?.hidden).toBe(true);
  setMascotShut(document.body, true);
  expect(document.body.querySelector(".mascot")?.hasAttribute("data-shut")).toBe(true);
  mascotLook(document.body, 1, 1);
  expect(document.body.querySelector<SVGGElement>(".mascot-eye")?.style.transform).toMatch(
    /^translate\(24px/,
  );
});

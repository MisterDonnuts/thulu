// @vitest-environment jsdom

import { expect, it, vi } from "vitest";

const ID = "0123456789abcdef";
const get = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ api: { get } }));

import { loadTaskPicks, taskChip, upgradeTaskIDs } from "./data";

it("names a task drawn before the list of tasks arrived", async () => {
  get.mockImplementation((path: string) =>
    Promise.resolve(
      path === "/tasks"
        ? [{ id: ID, title: "Export to CSV", stage: "done", status: "idle" }]
        : null,
    ),
  );
  const feed = document.createElement("div");
  feed.innerHTML = `${taskChip(ID)}<code>${ID}</code>${taskChip("fedcba9876543210")}`;
  expect(feed.textContent).not.toContain("Export to CSV");

  await loadTaskPicks();
  upgradeTaskIDs(feed);

  const names = [...feed.querySelectorAll("a[data-task]")].map((a) => a.textContent.trim());
  expect(names).toEqual([
    "#012345 Export to CSV",
    "#012345 Export to CSV",
    "#fedcba fedcba9876543210",
  ]);
});

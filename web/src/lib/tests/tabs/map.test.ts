import { describe, expect, it } from "vitest";

import type { MapOverview, ScreenDetail } from "../../test-map";
import { mapHTML, type MapView } from "./map";

const overview: MapOverview = {
  screens: [
    {
      path: "/login",
      title: "Sign in",
      variants: 1,
      cases: 2,
      environments: ["Staging"],
      last_seen: "2026-12-20T10:00:00Z",
      here: "not_verified",
    },
    {
      path: "/orders/:id",
      title: "Order",
      variants: 2,
      cases: 1,
      environments: ["Prod", "Staging"],
      last_seen: "2026-12-21T10:00:00Z",
      here: "verified",
    },
  ],
  places: [
    { environment_id: "e1", environment: "Staging", accounts: ["Admin"] },
    { environment_id: "e2", environment: "Prod", accounts: [] },
  ],
};

const screen: ScreenDetail = {
  path: "/orders/:id",
  title: "Order",
  here: "verified",
  variants: [],
  sightings: [
    {
      environment_id: "e2",
      environment: "Prod",
      account: "",
      version: "main@abc",
      case_id: "c1",
      case_key: "EV-4",
      seen_at: "2026-12-21T10:00:00Z",
    },
  ],
  out: [],
  in: [{ action: "click Orders", path: "/dashboard", times: 3, last_seen: "2026-12-21T10:00:00Z" }],
  cases: [{ id: "c1", key: "EV-4" }],
  flows: [],
};

const view = (over: Partial<MapView> = {}): MapView => ({
  project: "p1",
  context: { environment: "e1" },
  map: overview,
  coverage: { screens: 2, not_verified_here: ["/login"], stale: [], one_case: ["/orders/:id"] },
  screen: null,
  route: null,
  ...over,
});

describe("map tab", () => {
  it("says which pages were verified in the picked environment, and offers its accounts", () => {
    const html = mapHTML(view());
    expect(html).toContain("Not verified here");
    expect(html).toContain("Verified here");
    expect(html).toContain("1 not verified here");
    expect(html).toContain('data-tp-map-account="Admin"');
    expect(html).toContain('data-tp-map-screen="/orders/:id"');
  });

  it("everywhere has no not-verified count and no account chips", () => {
    const html = mapHTML(view({ context: {} }));
    expect(html).not.toContain("not verified here");
    expect(html).not.toContain("data-tp-map-account");
  });

  it("a picked page shows how to get there, its cases and where it was seen", () => {
    const html = mapHTML(view({ screen }));
    expect(html).toContain("How to get here");
    expect(html).toContain("click Orders");
    expect(html).toContain("#case-EV-4");
    expect(html).toContain("main@abc");
    expect(html).toContain("no login");
  });

  it("a route says when no replay went that way", () => {
    expect(mapHTML(view({ route: { from: "/a", to: "/b", steps: null } }))).toContain(
      "No replay went that way yet.",
    );
    const found = mapHTML(
      view({
        route: {
          from: "/login",
          to: "/orders/1",
          steps: [{ from: "/login", action: "click Sign in", to: "/orders/:id" }],
        },
      }),
    );
    expect(found).toContain("click Sign in");
  });

  it("an empty map says how it fills in", () => {
    expect(mapHTML(view({ map: { screens: [], places: [] } }))).toContain(
      "The map fills in as replays run",
    );
  });
});

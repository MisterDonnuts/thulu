import { describe, expect, it } from "vitest";

import {
  containerLine,
  finishedInstalls,
  machineLine,
  pendingWork,
  versionFootHTML,
  versionLinesHTML,
  type EngineMachine,
  type EngineVersion,
  type EngineVersions,
} from "./versions";

const eng = (over: Partial<EngineVersion> = {}): EngineVersion => ({
  engine: "claude-code",
  label: "Claude Code",
  pinned: "2.0.0",
  current: "2.0.0",
  latest: "2.1.0",
  update_available: true,
  machines: [],
  ...over,
});

const all = (e: EngineVersion, over: Partial<EngineVersions> = {}): EngineVersions => ({
  engines: [e],
  can_change: true,
  lookups_off: false,
  checked_at: "2026-12-01T00:00:00Z",
  ...over,
});

const mac = (over: Partial<EngineMachine> = {}): EngineMachine => ({
  runner_id: "r1",
  name: "mac",
  online: true,
  version: "2.0.0",
  update_available: true,
  can_update: true,
  ...over,
});

const acts = (html = "") => [...html.matchAll(/data-eng="([^"]+)"/g)].map((m) => m[1]);
const target = (html = "") => /data-to="([^"]+)"/.exec(html)?.[1];

describe("the version agents run", () => {
  it("offers the newest version and, once chosen, the way back", () => {
    const e = eng();
    const line = containerLine(e, all(e));
    expect(acts(line.actionsHTML)).toEqual(["update-version"]);
    expect(target(line.actionsHTML)).toBe("2.1.0");
    const chosen = eng({ chosen: "2.1.0", current: "2.1.0", update_available: false });
    const settled = containerLine(chosen, all(chosen));
    expect(acts(settled.actionsHTML)).toEqual(["reset-version"]);
    expect(settled.current).toBe(true);
  });

  it("offers nothing to change to whoever cannot, and says who can", () => {
    const e = eng();
    const line = containerLine(e, all(e, { can_change: false }));
    expect(line.actionsHTML).toBeUndefined();
    expect(line.note).toBeTruthy();
    expect(containerLine(e, all(e)).note).toBeUndefined();
  });

  it("offers nothing while it installs", () => {
    const e = eng({ installing: "2.1.0" });
    expect(containerLine(e, all(e)).actionsHTML).toBeUndefined();
    expect(containerLine(e, all(e)).note).toContain("2.1.0");
    expect(pendingWork(all(e))).toBe(true);
  });

  it("offers a retry after a failure, unless a newer version came out", () => {
    const to = (e: EngineVersion) => target(containerLine(e, all(e)).actionsHTML);
    expect(to(eng({ failed_version: "2.1.0" }))).toBe("2.1.0");
    expect(to(eng({ failed_version: "2.1.0", latest: "2.2.0" }))).toBe("2.2.0");
    expect(to(eng({ failed_version: "2.1.0", latest: undefined, update_available: false }))).toBe(
      "2.1.0",
    );
  });

  it("names the containers only next to a machine", () => {
    const alone = eng();
    expect(versionLinesHTML(alone, all(alone))).not.toContain("containers");
    const both = eng({ machines: [mac()] });
    expect(versionLinesHTML(both, all(both))).toContain("containers");
  });

  it("escapes what the install printed", () => {
    const e = eng({ failed_version: "2.1.0", error: "<img src=x>" });
    expect(versionLinesHTML(e, all(e))).not.toContain("<img");
  });

  it("tells how an install ended", () => {
    const before = all(eng({ installing: "2.1.0" }));
    expect(finishedInstalls(before, before)).toEqual([]);
    expect(finishedInstalls(null, all(eng()))).toEqual([]);
    expect(finishedInstalls(before, all(eng({ current: "2.1.0" })))[0]?.ok).toBe(true);
    expect(finishedInstalls(before, all(eng({ failed_version: "2.1.0" })))[0]?.ok).toBe(false);
  });
});

describe("the line that looks for newer versions", () => {
  it("offers the lookup only to whoever can change versions, and not with lookups off", () => {
    expect(acts(versionFootHTML(all(eng()), false))).toEqual(["check-versions"]);
    expect(acts(versionFootHTML(all(eng(), { can_change: false }), false))).toEqual([]);
    expect(acts(versionFootHTML(all(eng(), { lookups_off: true }), false))).toEqual([]);
  });

  it("escapes why the last lookup failed", () => {
    const html = versionFootHTML(all(eng(), { check_error: "<b>npm</b>" }), false);
    expect(html).toContain("text-danger");
    expect(html).not.toContain("<b>");
  });
});

describe("a machine's own version", () => {
  const line = (over: Partial<EngineMachine>) => machineLine(mac(over), eng());

  it("can be updated only while the machine is online and its runner knows how", () => {
    expect(acts(line({}).actionsHTML)).toEqual(["update-machine"]);
    for (const over of [{ online: false }, { can_update: false }]) {
      expect(line(over).actionsHTML).toBeUndefined();
      expect(line(over).note).toBeTruthy();
    }
    expect(line({ update_available: false })).toMatchObject({ current: true });
  });

  it("waits while an update is on its way", () => {
    for (const state of ["requested", "running"] as const) {
      const m = mac({ update: { id: "u1", state } });
      expect(machineLine(m, eng()).actionsHTML).toBeUndefined();
      expect(pendingWork(all(eng({ machines: [m] })))).toBe(true);
      expect(pendingWork(all(eng({ machines: [{ ...m, online: false }] })))).toBe(false);
    }
  });

  it("shows why an update failed and lets the person try again", () => {
    const failed = line({ update: { id: "u1", state: "failed", detail: "permission denied" } });
    expect(failed.note).toContain("permission denied");
    expect(failed.failed).toBe(true);
    expect(acts(failed.actionsHTML)).toEqual(["update-machine"]);
  });
});

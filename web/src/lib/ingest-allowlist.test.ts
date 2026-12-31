import { describe, expect, it } from "vitest";
import type { IngestToken } from "./ingest";
import { allowedCIDRs } from "./ingest-allowlist";

const token = (over: Partial<IngestToken> = {}): IngestToken => ({
  id: "t1",
  name: "collector",
  prefix: "oct_",
  status: "active",
  created_at: "2026-12-20T10:00:00Z",
  ...over,
});

describe("allowedCIDRs", () => {
  it("gives the addresses a token accepts", async () => {
    const list = [token({ allow_cidrs: ["10.0.0.0/8"] })];
    expect(await allowedCIDRs(() => Promise.resolve(list), "t1")).toEqual(["10.0.0.0/8"]);
  });

  it("gives an empty list for a token that accepts any address", async () => {
    expect(await allowedCIDRs(() => Promise.resolve([token()]), "t1")).toEqual([]);
  });

  it("does not take a failed read for a token that accepts any address", async () => {
    expect(await allowedCIDRs(() => Promise.reject(new Error("offline")), "t1")).toBeNull();
    expect(await allowedCIDRs(() => Promise.resolve([token({ id: "t2" })]), "t1")).toBeNull();
  });
});

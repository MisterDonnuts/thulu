import { describe, expect, it } from "vitest";

import { auditExportParams, filenameFromDisposition } from "./audit-export";

describe("auditExportParams", () => {
  it("sends the format alone when no filter is set", () => {
    expect(auditExportParams("csv", "").toString()).toBe("format=csv");
  });

  it("carries the kind filter the table is showing", () => {
    expect(auditExportParams("json", "task").toString()).toBe("format=json&kind=task");
  });
});

describe("filenameFromDisposition", () => {
  it("falls back when there is no header", () => {
    expect(filenameFromDisposition(null, "audit.csv")).toBe("audit.csv");
    expect(filenameFromDisposition("inline", "audit.csv")).toBe("audit.csv");
  });

  it("reads a plain filename, quoted or not", () => {
    expect(filenameFromDisposition('attachment; filename="a b.csv"', "x")).toBe("a b.csv");
    expect(filenameFromDisposition("attachment; filename=a.csv", "x")).toBe("a.csv");
  });

  it("prefers the RFC 5987 form and decodes it", () => {
    expect(
      filenameFromDisposition("attachment; filename=a.csv; filename*=UTF-8''cr%C3%B3nica.csv", "x"),
    ).toBe("crónica.csv");
  });

  it("keeps a percent sequence that does not decode", () => {
    expect(filenameFromDisposition("attachment; filename*=UTF-8''100%.csv", "x")).toBe("100%.csv");
  });
});

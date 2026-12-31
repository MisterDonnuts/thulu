import { describe, expect, it } from "vitest";

import type { Environment } from "./tests-api";
import {
  accountBody,
  accountPrefix,
  envChecksHTML,
  namesPreview,
  plainField,
} from "./test-accounts";

const row = (
  key: string,
  value = "",
  existing = false,
  op: "keep" | "replace" | "remove" = "keep",
) => ({
  uid: Math.random(),
  key,
  value,
  existing,
  op,
});

describe("accountPrefix", () => {
  it("matches the daemon's prefix", () => {
    expect(accountPrefix("Cliente común (B)")).toBe("CLIENTE_COMUN_B");
    expect(accountPrefix("  admin  staging ")).toBe("ADMIN_STAGING");
    expect(accountPrefix("2do usuario")).toBe("ACCOUNT_2DO_USUARIO");
    expect(accountPrefix("Una cuenta con un nombre largo")).toBe("UNA_CUENTA_CON_UN_NO");
    expect(accountPrefix("¿?")).toBe("");
  });
});

describe("accountBody", () => {
  it("sends every typed field on create and skips blank rows", () => {
    const { body, badKey, emptyValue } = accountBody(
      null,
      " Admin ",
      [row("EMAIL", "a@example.test"), row("PASSWORD", "pw"), row("", "")],
      ["e1"],
    );
    expect(badKey).toBeNull();
    expect(emptyValue).toBeNull();
    expect(body).toEqual({
      name: "Admin",
      environment_ids: ["e1"],
      fields: { EMAIL: "a@example.test", PASSWORD: "pw" },
    });
  });

  it("on edit sends only replaced and removed fields", () => {
    const acc = { id: "a1" } as Parameters<typeof accountBody>[0];
    const { body } = accountBody(
      acc,
      "Admin",
      [
        row("EMAIL", "", true),
        row("PASSWORD", "new", true, "replace"),
        row("OTP", "", true, "remove"),
      ],
      ["e1"],
    );
    expect(body.fields).toEqual({ PASSWORD: "new", OTP: null });
    const untouched = accountBody(acc, "Admin", [row("EMAIL", "", true)], ["e1"]).body;
    expect(untouched.fields).toBeUndefined();
  });

  it("leaves the links alone when they are out of reach", () => {
    expect(accountBody(null, "A", [row("EMAIL", "x")], null).body.environment_ids).toBeUndefined();
  });

  it("points at a bad key or a missing value", () => {
    expect(accountBody(null, "A", [row("email", "x")], []).badKey?.key).toBe("email");
    expect(accountBody(null, "A", [row("EMAIL", "")], []).emptyValue?.key).toBe("EMAIL");
  });
});

describe("namesPreview", () => {
  it("shows what cases get and drops removed fields", () => {
    expect(
      namesPreview("QA", [row("EMAIL", "", true), row("PIN", "", true, "remove"), row("")]),
    ).toEqual(["QA_EMAIL"]);
    expect(namesPreview("", [row("EMAIL")])).toEqual([]);
  });

  it("hides passwords and shows logins", () => {
    expect(plainField("EMAIL")).toBe(true);
    expect(plainField("PASSWORD")).toBe(false);
  });
});

describe("envChecksHTML", () => {
  const env = (id: string, project: string, secrets: "allowed" | "denied"): Environment =>
    ({
      id,
      kind: "project",
      name: id,
      display_name: id,
      project_name: project,
      is_production: false,
      can: {
        secrets:
          secrets === "allowed" ? { allowed: true } : { allowed: false, reason: "production" },
      },
    }) as unknown as Environment;

  it("groups by project and locks environments the caller can't change", () => {
    const html = envChecksHTML(
      [
        env("staging", "Shop", "allowed"),
        env("prod", "Shop", "denied"),
        env("dev", "Blog", "allowed"),
      ],
      new Set(["prod"]),
      new Set(["prod"]),
      true,
    );
    expect(html.match(/role="group"/g)).toHaveLength(2);
    expect(html).toMatch(
      /value="prod"[^>]*checked[^>]*disabled|value="prod"[^>]*disabled[^>]*checked|checked[^>]*value="prod"/,
    );
  });

  it("says when there are no environments", () => {
    expect(envChecksHTML([], new Set(), new Set(), true)).toContain(
      "There are no environments yet",
    );
  });
});

import { describe, expect, it } from "vitest";

import type { AccountRequest } from "../tests-api";
import { accountOptions, defaultAccount, secretPrefix } from "./accounts";

const request = (label: string, secrets: string[], enabledOn: string[]): AccountRequest => ({
  label,
  kind: "account",
  times: 1,
  last_at: "",
  tasks: [],
  secrets,
  enabled: enabledOn.length > 0,
  enabled_on: enabledOn,
});

describe("secretPrefix", () => {
  it("cuts at the last underscore and keeps a name without one", () => {
    expect(secretPrefix("QA_EMAIL")).toBe("QA");
    expect(secretPrefix("DEV_USER_PASSWORD")).toBe("DEV_USER");
    expect(secretPrefix("TOKEN")).toBe("TOKEN");
  });
});

describe("accountOptions", () => {
  const env = {
    id: "e1",
    secret_names: ["QA_EMAIL", "QA_PASSWORD", "DEV_EMAIL", "DEV_PASSWORD", "TOKEN"],
  };

  it("starts with no account, then requests on the env, then the remaining groups", () => {
    const opts = accountOptions(env, [
      request("Cuenta dev con perfil", ["DEV_EMAIL", "DEV_PASSWORD"], ["e1"]),
      request("Admin", ["ADMIN_EMAIL"], ["e2"]),
    ]);
    expect(opts.map((o) => o.label)).toEqual([
      "No account",
      "Cuenta dev con perfil",
      "QA",
      "TOKEN",
    ]);
    expect(opts[0].secrets).toEqual([]);
    expect(opts[2].secrets).toEqual(["QA_EMAIL", "QA_PASSWORD"]);
  });

  it("does not repeat a group a request already covers, in any order", () => {
    const opts = accountOptions(env, [request("QA", ["QA_PASSWORD", "QA_EMAIL"], ["e1"])]);
    expect(opts.filter((o) => o.secrets.includes("QA_EMAIL"))).toHaveLength(1);
    expect(opts.find((o) => o.secrets.includes("QA_EMAIL"))?.id).toBe("r:QA");
  });

  it("skips a request whose secrets the env does not have", () => {
    const opts = accountOptions(env, [request("Ghost", ["NOPE_EMAIL"], ["e1"])]);
    expect(opts.some((o) => o.label === "Ghost")).toBe(false);
  });

  it("gives an env without secrets only the no-account option", () => {
    const opts = accountOptions({ id: "e1", secret_names: null }, []);
    expect(opts).toHaveLength(1);
    expect(defaultAccount(opts).id).toBe("");
  });

  it("defaults to the first option with secrets", () => {
    expect(defaultAccount(accountOptions(env, [])).label).toBe("QA");
  });

  it("lists linked test accounts first and keeps their names out of the groups", () => {
    const opts = accountOptions(
      {
        id: "e1",
        secret_names: ["ADMIN_EMAIL", "ADMIN_OTP_SECRET", "ADMIN_PASSWORD", "QA_EMAIL"],
        accounts: [
          {
            id: "a1",
            name: "Admin",
            secret_names: ["ADMIN_EMAIL", "ADMIN_OTP_SECRET", "ADMIN_PASSWORD"],
          },
        ],
      },
      [request("Admin pedido", ["ADMIN_PASSWORD", "ADMIN_EMAIL", "ADMIN_OTP_SECRET"], ["e1"])],
    );
    expect(opts.map((o) => o.id)).toEqual(["", "a:a1", "g:QA"]);
    expect(defaultAccount(opts).id).toBe("a:a1");
  });
});

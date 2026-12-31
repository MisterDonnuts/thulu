// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { environment } from "../fixtures.test";
import { accountRowHTML, envLineAndBadge, envRowHTML, envsHTML } from "./envs";

describe("Entornos y cuentas", () => {
  it("says an environment with a URL is ready", () => {
    const r = envLineAndBadge(environment(), false);
    expect(r.line).toEqual(["dev.web-app.example.com", "URL set"]);
    expect(r.badge).toContain("ready");
  });

  it("adds the production rule", () => {
    expect(envLineAndBadge(environment({ is_production: true }), false).line[2]).toContain(
      "only cases safe for production",
    );
  });

  it("warns when the URL is missing", () => {
    const r = envLineAndBadge(environment({ base_url: "" }), false);
    expect(r.line).toEqual(["No URL: agents test on their own copy"]);
    expect(r.badge).toContain("URL missing");
  });

  it("shows a sandbox and why it cannot start", () => {
    const sb = environment({
      kind: "sandbox",
      sandbox: {
        environment_id: "e9",
        available: false,
        reason: "no_init_script",
        port: 0,
        default_branch: "main",
        init_script_url: "/project/?id=p1#sandbox",
      },
    });
    const r = envLineAndBadge(sb, true);
    expect(r.line[0]).toContain("init script");
    expect(r.badge).toContain("badge-warn");
    expect(r.badge).toContain("unavailable");
    expect(r.badge).not.toContain("init script");
    expect(r.why).not.toBe("");
    const row = document.createElement("div");
    row.innerHTML = envRowHTML(sb, { envs: [], accounts: null, canWrite: true, canAdmin: true });
    expect(row.querySelector(".row .ev-sandbox-off")).toBeNull();
    expect(row.querySelectorAll("[data-tp-env-row] > .tp-erow-why .ev-sandbox-off")).toHaveLength(
      1,
    );
  });

  it("lists the collections and the edit button", () => {
    const html = envRowHTML(environment(), {
      envs: [],
      accounts: null,
      canWrite: true,
      canAdmin: false,
    });
    expect(html).toContain("Smoke");
    expect(html).toContain('data-tp-env-edit="e1"');
    expect(
      envRowHTML(environment(), { envs: [], accounts: null, canWrite: false, canAdmin: false }),
    ).not.toContain("data-tp-env-edit");
  });

  it("writes an account row", () => {
    const envs = [environment()];
    const html = accountRowHTML(
      {
        label: "Mailbox with alias",
        kind: "third_party_account",
        times: 3,
        last_at: "",
        tasks: [{ id: "t1", key: "SHOP-9001", board_id: "bd" }],
        secrets: [],
        enabled: false,
        enabled_on: ["e1"],
      },
      envs,
    );
    expect(html).toContain("Third-party account");
    expect(html).toContain(">Staging</span>");
    expect(html).toContain("SHOP-9001");
    expect(html).toContain("asked for 3 times");
  });

  it("says when no case asked for an account", () => {
    const html = envsHTML({
      envs: [],
      accounts: { requests: [], credentials_url: "/credentials/" },
      canWrite: true,
      canAdmin: false,
    });
    expect(html).toContain("No test accounts yet.");
    expect(html).toContain("New account");
    expect(html).toContain("data-tp-acct-new");
    expect(html).not.toContain('href="/credentials/"');
    expect(html).toContain("New environment");
  });

  it("lists the accounts on these environments and the unlinked ones", () => {
    const envs = [environment()];
    const acct = (id: string, environment_ids: string[]) => ({
      id,
      workspace_id: "ws",
      name: `Account ${id}`,
      prefix: id.toUpperCase(),
      fields: ["EMAIL", "PASSWORD"],
      secret_names: [`${id.toUpperCase()}_EMAIL`, `${id.toUpperCase()}_PASSWORD`],
      environment_ids,
      created_by: "",
      created_at: "",
      updated_at: "",
    });
    const html = envsHTML({
      envs,
      accounts: { requests: [], credentials_url: "/credentials/" },
      testAccounts: [acct("qa", ["e1", "other"]), acct("loose", []), acct("far", ["other"])],
      canWrite: true,
      canAdmin: false,
    });
    expect(html).toContain("Account qa");
    expect(html).toContain("QA_EMAIL, QA_PASSWORD");
    expect(html).toContain("and 1 environment of another project");
    expect(html).toContain("Account loose");
    expect(html).toContain("no environment");
    expect(html).not.toContain("Account far");
    expect(html).toContain('data-tp-acct-edit="qa"');
  });

  it("offers to create an account an agent asked for", () => {
    const html = accountRowHTML(
      {
        label: "Admin",
        kind: "test_account",
        times: 1,
        last_at: "",
        tasks: [],
        secrets: [],
        enabled: false,
        enabled_on: [],
      },
      [],
      true,
    );
    expect(html).toContain('data-tp-acct-from="Admin"');
  });
});

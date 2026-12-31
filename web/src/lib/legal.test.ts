// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { contactHref, fillLegalIdentity, providerNames } from "./legal";

describe("contactHref", () => {
  it("links an email address as mail", () => {
    expect(contactHref(" privacy@example.com ")).toBe("mailto:privacy@example.com");
  });

  it("links an https page as itself", () => {
    expect(contactHref("https://example.com/privacy")).toBe("https://example.com/privacy");
  });

  it("links nothing else, a script URL least of all", () => {
    expect(contactHref("javascript:alert(1)")).toBeNull();
    expect(contactHref("http://example.com")).toBeNull();
    expect(contactHref("Calle Falsa 123, Buenos Aires")).toBeNull();
    expect(contactHref("")).toBeNull();
  });
});

describe("providerNames", () => {
  it("joins the configured providers' names", () => {
    expect(
      providerNames({
        sso_providers: [
          { key: "oidc", name: "Example ID" },
          { key: "github", name: "GitHub" },
        ],
      }),
    ).toBe("Example ID, GitHub");
  });

  it("is empty without providers", () => {
    expect(providerNames({})).toBe("");
  });
});

describe("fillLegalIdentity", () => {
  const page = () => {
    const root = document.createElement("p");
    root.innerHTML = '<em data-legal="entity">none</em>, <em data-legal="contact">none</em>';
    return root;
  };

  it("puts what the operator set in place of the gap", () => {
    const root = page();
    fillLegalIdentity(root, { legal: { entity: "Acme", contact: "privacy@example.com" } });
    expect(root.innerHTML).toBe(
      'Acme, <a href="mailto:privacy@example.com">privacy@example.com</a>',
    );
  });

  it("writes a contact that is no address as text", () => {
    const root = page();
    fillLegalIdentity(root, { legal: { contact: "<b>Calle Falsa 123</b>" } });
    expect(root.innerHTML).toBe(
      '<em data-legal="entity">none</em>, &lt;b&gt;Calle Falsa 123&lt;/b&gt;',
    );
  });

  it("leaves the gaps of what is not set", () => {
    const root = page();
    fillLegalIdentity(root, {});
    expect(root.innerHTML).toBe(page().innerHTML);
  });
});

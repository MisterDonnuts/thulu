import { describe, expect, it } from "vitest";

import { sandboxReasonHTML } from "./evidence-html";

describe("sandboxReasonHTML", () => {
  const script = "/project/?id=p1#init-script";

  it("links to the init script when it can't come up", () => {
    const html = sandboxReasonHTML("no_init_script", script, true);
    expect(html).toContain("The project has no init script");
    expect(html).toContain(`href="${script}"`);
    expect(html).toContain("Write the init script");
  });

  it("tells a caller who can't save the init script to ask an admin", () => {
    const html = sandboxReasonHTML("no_init_script", script);
    expect(html).toContain("Ask a workspace admin to add it.");
    expect(html).not.toContain("/project/?id=p1");
  });
});

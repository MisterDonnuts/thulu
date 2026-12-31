import { describe, expect, it } from "vitest";
import { fromAnotherBuild, scriptStem } from "./build-reload";

const DRAWER = "/_astro/ChatDrawer.astro_astro_type_script_index_0_lang";

describe("build-reload", () => {
  it("drops only the hash from a script's name", () => {
    expect(scriptStem(`${DRAWER}.CnlAzP2o.js`)).toBe(DRAWER);
    expect(scriptStem(`http://localhost:8585${DRAWER}.CnlAzP2o.js`)).toBe(DRAWER);
  });

  it("tells a page of the same build from one of a new deploy", () => {
    const now = [`${DRAWER}.CnlAzP2o.js`, "/_astro/Layout.a1b2c3d4.js"];
    expect(fromAnotherBuild(now, [`${DRAWER}.CnlAzP2o.js`, "/_astro/tasks.e5f6g7h8.js"])).toBe(
      false,
    );
    expect(fromAnotherBuild(now, [`${DRAWER}.Zz9_xY-1.js`])).toBe(true);
    expect(fromAnotherBuild(now, [`http://localhost:8585${DRAWER}.CnlAzP2o.js`])).toBe(false);
  });
});

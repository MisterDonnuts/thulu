import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it } from "vitest";

import { t } from "../i18n";
import { normalize } from "./parity-normalize";
import Brand from "./Brand.astro";
import Gate from "./Gate.astro";

let container: AstroContainer;
beforeAll(async () => {
  container = await AstroContainer.create();
});

async function draw(
  piece: Parameters<AstroContainer["renderToString"]>[0],
  props: Record<string, string>,
  slot = "",
): Promise<string> {
  return normalize(await container.renderToString(piece, { props, slots: { default: slot } }));
}

const logo =
  '<svg class="brand-logo" viewBox="0 0 1636 512" role="img" aria-label="Thulu"><use href="#i-thulu"></use></svg>';

describe("Brand.astro", () => {
  it("is a link only when it leads somewhere", async () => {
    expect(await draw(Brand, { label: "Thulu", href: "/" })).toBe(
      normalize(`<a class="brand" href="/">${logo}</a>`),
    );
    expect(await draw(Brand, { label: "Thulu", size: "lg", class: "x" }, "Beta")).toBe(
      normalize(`<span class="brand brand-lg x">${logo}Beta</span>`),
    );
  });
});

describe("Gate.astro", () => {
  it("draws the logo over what it holds and keeps its attributes", async () => {
    expect(await draw(Gate, { id: "card" }, "<h1>Sign in</h1>")).toBe(
      normalize(
        '<div class="gate-card" id="card"><svg class="gate-tentacle" viewBox="0 0 125 163" aria-hidden="true"><use href="#i-tentacle"></use></svg>' +
          `<span class="brand brand-lg gate-brand">${logo.replace("Thulu", t("layout.brand.name"))}</span><h1>Sign in</h1></div>`,
      ),
    );
  });
});

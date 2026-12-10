// Blur in the live view what a person watching should not read: password fields, fields that hold a
// secret the agent typed (data-thulu-secret, set by browser_type) and the take's redact_css.
// The style goes in through an init script (every new document) and once into the current page, so
// it survives navigations. A take's own blur (overlays.js installCinema) does the same while it films.

const installed = new WeakMap();

export const LIVE_REDACT_BASE = ["input[type=password]", "[data-thulu-secret]"];

function applyRedaction(selectors) {
  const id = "thulu-live-redact";
  const put = () => {
    const root = document.head || document.documentElement;
    if (!root) return false;
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement("style");
      el.id = id;
      root.appendChild(el);
    }
    el.textContent = `${selectors.join(",")}{filter:blur(10px) !important}`; // i18n-ignore CSS
    return true;
  };
  if (!put()) document.addEventListener("DOMContentLoaded", put, { once: true });
}

/**
 * Idempotent per page: a second call with the same selectors does nothing; new selectors are
 * added to the page's list.
 * @param {import('playwright').Page} page
 * @param {string[]} css  extra selectors (a take's redact_css)
 */
export async function installLiveRedaction(page, css = []) {
  const prev = installed.get(page);
  const selectors = [...new Set([...LIVE_REDACT_BASE, ...(prev ?? []), ...css.filter(Boolean)])];
  if (prev && selectors.length === prev.length) return;
  installed.set(page, selectors);
  await page.context().addInitScript(applyRedaction, selectors);
  await page.evaluate(applyRedaction, selectors).catch(() => {});
}

/** Mark the element a secret is typed into, so the live view, screenshots and the take's video blur it. */
export async function markSecretField(locatorOrHandle) {
  await locatorOrHandle.evaluate((el) => el.setAttribute("data-thulu-secret", "1")).catch(() => {});
}

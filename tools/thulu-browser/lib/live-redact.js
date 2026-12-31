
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

export async function installLiveRedaction(page, css = []) {
  const prev = installed.get(page);
  const selectors = [...new Set([...LIVE_REDACT_BASE, ...(prev ?? []), ...css.filter(Boolean)])];
  if (prev && selectors.length === prev.length) return;
  installed.set(page, selectors);
  await page.context().addInitScript(applyRedaction, selectors);
  await page.evaluate(applyRedaction, selectors).catch(() => {});
}

export async function markSecretField(locatorOrHandle) {
  await locatorOrHandle.evaluate((el) => el.setAttribute("data-thulu-secret", "1")).catch(() => {});
}

export async function isPasswordField(locatorOrHandle) {
  return locatorOrHandle.evaluate((el) => el instanceof HTMLInputElement && el.type === "password").catch(() => false);
}

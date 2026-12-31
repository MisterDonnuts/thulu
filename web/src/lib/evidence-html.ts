import { t } from "../i18n";
import { needsInitScript, reasonLabel } from "./evidence-view";
import { safeUrl } from "./safe-url";
import { calloutHTML, esc } from "./ui";

export function sandboxReasonHTML(
  reason: string | undefined,
  initScriptURL: string,
  canAdmin = false,
): string {
  const href = safeUrl(initScriptURL);
  const writing = reason === "no_init_script";
  let why = reasonLabel(reason);
  let fix = "";
  if (needsInitScript(reason) && !canAdmin)
    why += ` ${writing ? t("evidence.sandbox.ask_admin_write") : t("evidence.sandbox.ask_admin_fix")}`;
  else if (needsInitScript(reason) && href)
    fix = `<a href="${esc(href)}">${esc(writing ? t("evidence.sandbox.write_script") : t("evidence.sandbox.edit_script"))}</a>`;
  return calloutHTML({
    icon: "i-info",
    body: why,
    actionsHTML: fix || undefined,
    cls: "ev-sandbox-off",
  });
}

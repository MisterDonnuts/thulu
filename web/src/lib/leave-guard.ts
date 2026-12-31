import { t } from "../i18n";
import { holdBack, pageSignal } from "./page";
import { confirmDialog } from "./ui";

export function guardUnsaved(
  isDirty: () => boolean,
  signal: AbortSignal = pageSignal(),
  ask: () => Promise<boolean> = confirmDiscard,
): void {
  let agreed = false;
  window.addEventListener(
    "beforeunload",
    (e) => {
      if (isDirty()) e.preventDefault();
    },
    { signal },
  );
  document.addEventListener(
    "astro:before-preparation",
    (e) => {
      const mayGo = agreed || !isDirty();
      agreed = false;
      if (!mayGo) e.preventDefault();
    },
    { signal },
  );
  holdBack(isDirty, async () => (agreed = await ask()), signal);
}

export function confirmDiscard(): Promise<boolean> {
  return confirmDialog({
    title: t("ui.leave.title"),
    message: t("ui.leave.message"),
    confirmLabel: t("ui.leave.discard"),
    cancelLabel: t("ui.leave.stay"),
    danger: true,
  });
}

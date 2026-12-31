import { confirmDiscard } from "./leave-guard";

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export function formState(host: HTMLElement): string {
  return JSON.stringify(
    Array.from(host.querySelectorAll<Control>("input, select, textarea"))
      .filter((el) => !el.closest("[data-no-dirty]"))
      .map((el) =>
        el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")
          ? el.checked
          : el.value,
      ),
  );
}

export interface FormWatch {
  dirty: () => boolean;
  mark: () => void;
}

export function watchForm(host: HTMLElement): FormWatch {
  let base = formState(host);
  let touched = false;
  host.addEventListener("focusin", () => {
    if (!touched) base = formState(host);
  });
  for (const type of ["input", "change"])
    host.addEventListener(type, (ev) => {
      if (!(ev.target as Element).closest("[data-no-dirty]")) touched = true;
    });
  return {
    dirty: () => touched && formState(host) !== base,
    mark() {
      touched = false;
      base = formState(host);
    },
  };
}

export function askBeforeClose(dirty: () => boolean, close: () => void): () => boolean {
  let asking = false;
  return () => {
    if (!dirty()) return true;
    if (!asking) {
      asking = true;
      void confirmDiscard().then((ok) => {
        asking = false;
        if (ok) close();
      });
    }
    return false;
  };
}

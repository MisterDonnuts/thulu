import { shownURL } from "./page";

const here = () => window.location.pathname.replace(/\/+$/, "");

const withoutHash = (url: string) => url.split("#", 1)[0];

export function onAddressChange(
  type: "popstate" | "hashchange",
  fn: () => void,
  signal: AbortSignal,
): void {
  const mine = here();
  window.addEventListener(
    type,
    () => {
      if (here() === mine && withoutHash(shownURL()) === withoutHash(window.location.href)) fn();
    },
    { signal },
  );
}

// The screenshot viewer (#shot-modal in tests.astro): one image at a time, prev/next, open in a tab.

import { t } from "../../../i18n";
import { bindModal } from "../../modal";

interface ShotBinding {
  modal: ReturnType<typeof bindModal>;
  urls: string[];
  at: number;
}

// The page's markup is new on every showing of /tests/, so the binding is per element.
const bound = new WeakMap<HTMLElement, ShotBinding>();

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function show(b: ShotBinding, i: number): void {
  if (!b.urls.length) return;
  b.at = (i + b.urls.length) % b.urls.length;
  const url = b.urls[b.at];
  const total = b.urls.length;
  const img = el<HTMLImageElement>("shot-img");
  if (img) {
    img.src = url;
    img.alt = t("evidence.detail.capture_aria", { n: b.at + 1, total });
  }
  const open = el<HTMLAnchorElement>("shot-open");
  if (open) open.href = url;
  const count = el("shot-count");
  if (count) count.textContent = t("evidence.detail.capture_count", { n: b.at + 1, total });
  for (const id of ["shot-prev", "shot-next"]) {
    const btn = el(id);
    if (btn) btn.hidden = total < 2;
  }
}

function binding(overlay: HTMLElement): ShotBinding {
  const known = bound.get(overlay);
  if (known) return known;
  const b: ShotBinding = { modal: bindModal(overlay), urls: [], at: 0 };
  el("shot-prev")?.addEventListener("click", () => show(b, b.at - 1));
  el("shot-next")?.addEventListener("click", () => show(b, b.at + 1));
  bound.set(overlay, b);
  return b;
}

export function openShot(urls: string[], start = 0): void {
  const overlay = el("shot-modal");
  if (!overlay || !urls.length) return;
  const b = binding(overlay);
  b.urls = urls;
  show(b, start);
  b.modal.open(el("shot-next"));
}

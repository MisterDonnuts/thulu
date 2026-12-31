import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./gallery.css";
import * as ui from "../src/lib/ui";
import { bindDrawer } from "../src/lib/drawer";
import { bindModal, closeTopModal, openModal } from "../src/lib/modal";
import { EXAMPLES, OVERLAYS } from "./examples";

const root = ui.$("gallery");
const names = Object.keys(EXAMPLES).sort();
const themes = [
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
];
const wanted = new URLSearchParams(location.search).get("theme");
const system = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
const theme = themes.find((t) => t.value === wanted)?.value ?? system;
document.documentElement.dataset.theme = theme;

root.innerHTML =
  `<div class="g-page"><nav class="g-nav" aria-label="Families">` +
  ui.segmentedHTML("g-page-theme", themes, theme, { label: "Theme", size: "sm" }) +
  names.map((n) => `<a href="#${n}">${n}</a>`).join("") +
  `</nav><main>` +
  names
    .map(
      (n) =>
        `<section class="g-family" id="${n}">` +
        ui.sectionHeadHTML({ title: n, level: 3 }) +
        EXAMPLES[n]
          .map(
            (e) =>
              `<small>${ui.esc(e.name)}</small>` +
              `<div class="g-example${e.column ? " is-column" : ""}">${e.html}</div>`,
          )
          .join("") +
        `</section>`,
    )
    .join("") +
  `</main></div>${OVERLAYS}`;

ui.bindFolds();
ui.bindLogs();
const toast = ui.makeToast();
const drawer = bindDrawer(ui.$("g-drawer"));
for (const size of ["sm", "md", "lg", "search"]) bindModal(ui.$(`g-modal-${size}`));
root.addEventListener("change", (e) => {
  const el = e.target as HTMLInputElement;
  if (el.name === "g-page-theme") document.documentElement.dataset.theme = el.value;
});
root.addEventListener("click", (e) => {
  const el = (e.target as Element).closest<HTMLElement>("[data-open],[data-toast]");
  if (el?.dataset.toast) toast("Something happened", el.dataset.toast as ui.ToastKind);
  const open = el?.dataset.open;
  if (open === "confirm")
    void ui.confirmDialog({
      title: "Delete project?",
      message: "Its tasks go with it.",
      confirmLabel: "Delete",
      danger: true,
    });
  else if (open === "drawer") drawer.open();
  else if (open) openModal(ui.$(`g-${open}`));
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeTopModal();
});
for (const card of root.querySelectorAll<HTMLElement>(".task-card"))
  card.querySelector(".task-card-title")!.textContent = card.dataset.title ?? "";

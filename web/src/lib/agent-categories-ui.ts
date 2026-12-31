import { t } from "../i18n";
import { api } from "./api";
import {
  CATEGORY_NAME_MAX,
  categoriesOf,
  cleanCategoryName,
  moveCategory,
  type AgentCategories,
  type AgentGroup,
} from "./agent-categories";
import {
  $,
  bindModal,
  buttonHTML,
  confirmDialog,
  emptyRowHTML,
  esc,
  fieldHTML,
  groupHeadHTML,
  inputHTML,
  modalEl,
  noteHTML,
  setFieldError,
  type MenuEntry,
} from "./ui";

export function categoryHeadHTML(g: AgentGroup<unknown>, folded: boolean): string {
  return groupHeadHTML({
    as: "button",
    expanded: !folded,
    title: g.name,
    meta: String(g.items.length),
    attrs: { "data-cat-toggle": g.id },
  });
}

export function categoryMenuEntries(
  cats: AgentCategories,
  current: string,
  canAdmin: boolean,
): MenuEntry[] {
  const choice = (id: string, title: string): MenuEntry => ({
    title,
    role: "menuitemradio",
    checked: current === id,
    disabled: !canAdmin,
    attrs: { "data-cat-pick": id },
  });
  return [
    ...cats.categories.map((c) => choice(c.id, c.name)),
    choice("", t("agents.categories.none")),
    { sep: true },
    {
      title: t("agents.categories.manage"),
      icon: "folder",
      disabled: !canAdmin,
      attrs: { "data-cat-manage": "" },
    },
  ];
}

export function errorText(e: unknown): string {
  return e instanceof Error && e.message ? e.message : t("agents.errors.unknown");
}

export async function fileAgent(agent: string, categoryID: string): Promise<void> {
  await api.put(`/agent-categories/agents/${encodeURIComponent(agent)}`, {
    category_id: categoryID,
  });
}

export async function loadCategories(): Promise<AgentCategories> {
  return categoriesOf(await api.get<AgentCategories>("/agent-categories"));
}

export interface CategoryManager {
  open(): void;
}

export function mountCategoryManager(o: {
  current: () => AgentCategories;
  onChange: (cats: AgentCategories) => void;
  toast: (msg: string, tone: "ok" | "err", ms?: number) => void;
}): CategoryManager {
  const overlay = modalEl({
    id: "cat-modal",
    title: t("agents.categories.title"),
    icon: "folder",
    size: "md",
    lede: t("agents.categories.lede"),
    bodyHTML:
      `<div class="cat-manage-list" id="cat-list"></div>` +
      `<form class="cat-manage-add" id="cat-add-form">` +
      fieldHTML({
        label: t("agents.categories.new_label"),
        for: "cat-add",
        errorId: "cat-add-error",
        control: inputHTML({
          attrs: {
            id: "cat-add",
            maxlength: CATEGORY_NAME_MAX,
            autocomplete: "off",
            placeholder: t("agents.categories.new_placeholder"),
          },
        }),
      }) +
      buttonHTML({ label: t("agents.categories.add"), icon: "plus", type: "submit" }) +
      `</form>`,
    footHTML: buttonHTML({
      label: t("agents.buttons.done"),
      variant: "primary",
      kbd: t("common.kbd.esc"),
      attrs: { "data-modal-close": "" },
    }),
  });
  const modal = bindModal(overlay);
  const list = $("cat-list");
  const add = $("cat-add") as HTMLInputElement;

  const fail = (e: unknown) =>
    o.toast(t("agents.categories.errors.save_failed", { error: errorText(e) }), "err", 4500);

  async function refresh() {
    o.onChange(await loadCategories());
    render();
  }

  function render() {
    const cats = o.current();
    const counts = new Map<string, number>();
    for (const id of Object.values(cats.agents)) counts.set(id, (counts.get(id) ?? 0) + 1);
    const last = cats.categories.length - 1;
    list.innerHTML = cats.categories.length
      ? cats.categories
          .map(
            (c, i) =>
              `<div class="cat-manage-row" data-cat="${esc(c.id)}">` +
              inputHTML({
                attrs: {
                  value: c.name,
                  maxlength: CATEGORY_NAME_MAX,
                  "data-cat-name": true,
                  "aria-label": t("agents.categories.name_label"),
                },
              }) +
              noteHTML({
                tag: "span",
                cls: "cat-manage-count",
                text: t("agents.categories.count", { count: counts.get(c.id) ?? 0 }),
              }) +
              buttonHTML({
                label: t("agents.categories.move_up"),
                icon: "arrow-up",
                iconOnly: true,
                disabled: i === 0,
                attrs: { "data-cat-move": "-1" },
              }) +
              buttonHTML({
                label: t("agents.categories.move_down"),
                icon: "arrow-down",
                iconOnly: true,
                disabled: i === last,
                attrs: { "data-cat-move": "1" },
              }) +
              buttonHTML({
                label: t("agents.categories.delete"),
                icon: "trash",
                iconOnly: true,
                variant: "danger",
                attrs: { "data-cat-delete": "" },
              }) +
              `</div>`,
          )
          .join("")
      : emptyRowHTML(t("agents.categories.empty"), { as: "div" });
  }

  async function rename(input: HTMLInputElement) {
    const id = input.closest<HTMLElement>("[data-cat]")?.dataset.cat;
    const cat = o.current().categories.find((c) => c.id === id);
    if (!id || !cat) return;
    const name = cleanCategoryName(input.value);
    if (!name || name === cat.name) {
      input.value = cat.name;
      return;
    }
    try {
      await api.patch(`/agent-categories/${encodeURIComponent(id)}`, { name });
      await refresh();
    } catch (e) {
      input.value = cat.name;
      fail(e);
    }
  }

  list.addEventListener("change", (e) => {
    const input = (e.target as HTMLElement).closest<HTMLInputElement>("[data-cat-name]");
    if (input) void rename(input);
  });
  list.addEventListener("keydown", (e) => {
    const input = (e.target as HTMLElement).closest<HTMLInputElement>("[data-cat-name]");
    if (input && e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
  });
  list.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    const id = btn?.closest<HTMLElement>("[data-cat]")?.dataset.cat;
    if (!btn || !id || btn.disabled) return;
    if (btn.dataset.catMove) void move(id, btn.dataset.catMove === "1" ? 1 : -1);
    else if (btn.hasAttribute("data-cat-delete")) void remove(id);
  });

  async function move(id: string, step: -1 | 1) {
    const ids = moveCategory(o.current().categories, id, step);
    if (!ids) return;
    try {
      await api.put("/agent-categories/order", { ids });
      await refresh();
      list
        .querySelector<HTMLElement>(`[data-cat="${CSS.escape(id)}"] [data-cat-move="${step}"]`)
        ?.focus();
    } catch (e) {
      fail(e);
    }
  }

  async function remove(id: string) {
    const cat = o.current().categories.find((c) => c.id === id);
    if (!cat) return;
    const ok = await confirmDialog({
      title: t("agents.categories.delete_title", { name: cat.name }),
      message: t("agents.categories.delete_message"),
      confirmLabel: t("agents.categories.delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/agent-categories/${encodeURIComponent(id)}`);
      await refresh();
    } catch (e) {
      fail(e);
    }
  }

  $("cat-add-form").addEventListener("submit", (e) => {
    e.preventDefault();
    void create();
  });

  async function create() {
    const name = cleanCategoryName(add.value);
    if (!name) {
      setFieldError(add, t("agents.categories.errors.name_required"));
      add.focus();
      return;
    }
    setFieldError(add, "");
    try {
      await api.post("/agent-categories", { name });
      add.value = "";
      await refresh();
    } catch (e) {
      setFieldError(add, errorText(e));
    }
  }

  return {
    open() {
      render();
      setFieldError(add, "");
      add.value = "";
      modal.open(add);
    },
  };
}

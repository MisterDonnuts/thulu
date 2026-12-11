import { t } from "../../i18n";
import { reasonLabel } from "../evidence-view";
import {
  bindMenu,
  floatAt,
  menuHTML,
  menuItemsHTML,
  type MenuEntry,
  type MenuHandle,
} from "../ui/menu";
import type { Collection } from "../tests-api";
import type { MembershipBody, MembershipResult } from "./collections-store";
import type { TestsCtx } from "./context";
import { envList, scheduleText } from "./format";

const NEW_ATTR = "data-tp-col-new";
const COL_ATTR = "data-tp-col";

function inCount(c: Collection, caseIds: string[]): number {
  const members = new Set(c.case_ids);
  return caseIds.filter((id) => members.has(id)).length;
}

export function collectionSummary(c: Collection): string {
  return t("tests.common.cols_menu.summary", {
    when: scheduleText(c.trigger, c.schedule, c.schedule_tz),
    where: envList(c.environments),
  });
}

export function collectionsMenuEntries(
  cols: Collection[],
  caseIds: string[],
  canCreate = true,
): MenuEntry[] {
  const n = caseIds.length;
  const items: MenuEntry[] = [...cols]
    .sort((a, b) => a.position - b.position)
    .map((c) => {
      if (c.mode === "all") {
        return {
          title: c.name,
          sub: t("tests.common.cols_menu.all_library"),
          box: true,
          checked: true,
          role: "menuitemcheckbox",
          disabled: true,
          attrs: { [COL_ATTR]: c.id },
        };
      }
      const k = inCount(c, caseIds);
      const checked = k === 0 ? false : k === n ? true : "mixed";
      let sub = collectionSummary(c);
      if (n > 1 && k === n) sub = t("tests.common.cols_menu.all_in");
      else if (n > 1 && k > 0) sub = t("tests.common.cols_menu.some_in", { count: k, total: n });
      const edit = c.can.edit;
      const disabled = !edit.allowed;
      return {
        title: c.name,
        sub: disabled ? reasonLabel(edit.reason) : sub,
        box: true,
        checked,
        role: "menuitemcheckbox",
        disabled: disabled || undefined,
        attrs: { [COL_ATTR]: c.id },
      };
    });
  if (!canCreate)
    return items.length ? items : [{ note: t("tests.collections.cols_menu_no_project") }];
  return [
    ...items,
    ...(items.length ? [{ sep: true } as const] : []),
    { title: t("tests.common.cols_menu.new", { count: n }), attrs: { [NEW_ATTR]: "" } },
  ];
}

function idsAt(rec: Record<string, string[]>, id: string): string[] {
  return Object.hasOwn(rec, id) ? rec[id] : [];
}

export function membershipBody(c: Collection, caseIds: string[]): MembershipBody {
  const all = inCount(c, caseIds) === caseIds.length;
  return all
    ? { case_ids: caseIds, add: [], remove: [c.id] }
    : { case_ids: caseIds, add: [c.id], remove: [] };
}

export function membershipToast(
  c: Collection,
  res: MembershipResult,
  keys: Record<string, string> = {},
): string {
  const removed = idsAt(res.removed, c.id);
  const added = idsAt(res.added, c.id);
  const ids = removed.length ? removed : added;
  const one = ids.length === 1 ? (Object.hasOwn(keys, ids[0]) ? keys[ids[0]] : ids[0]) : "";
  let msg: string;
  if (removed.length) {
    msg = one
      ? t("tests.common.cols_menu.removed_one", { key: one, name: c.name })
      : t("tests.common.cols_menu.removed", { count: removed.length, name: c.name });
  } else {
    msg = one
      ? t("tests.common.cols_menu.added_one", { key: one, name: c.name })
      : t("tests.common.cols_menu.added", { count: added.length, name: c.name });
  }
  const off = idsAt(res.prod_staging_only, c.id).length;
  if (!off) return msg;
  const where = envList(c.environments.filter((e) => !e.is_production));
  const it = one !== "" && off === 1;
  let note: string;
  if (it)
    note = where
      ? t("tests.common.cols_menu.prod_only_it", { where })
      : t("tests.common.cols_menu.prod_skip_it");
  else
    note = where
      ? t("tests.common.cols_menu.prod_only", { count: off, where })
      : t("tests.common.cols_menu.prod_skip", { count: off });
  return `${msg} ${note}`;
}

interface OpenState {
  canCreate: boolean;
  caseIds: string[];
  keys: Record<string, string>;
  cols: Collection[];
  handle: MenuHandle;
  menu: HTMLElement;
  anchor: HTMLElement;
}

const bound = new WeakMap<HTMLElement, OpenState>();
let seq = 0;

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function openCollectionsMenu(
  anchor: HTMLElement,
  caseIds: string[],
  ctx: TestsCtx,
  o: { onDone?: () => void; keys?: Record<string, string> } = {},
): void {
  const known = bound.get(anchor);
  if (known?.menu.isConnected) {
    known.caseIds = caseIds;
    known.keys = o.keys ?? {};
    if (known.handle.isOpen()) paint(known);
    return;
  }
  const id = `tp-cols-menu-${++seq}`;
  anchor.insertAdjacentHTML(
    "afterend",
    menuHTML([], { id, label: t("tests.common.cols_menu.label"), density: "rich", floating: true }),
  );
  const menu = document.getElementById(id);
  if (!menu) return;
  const state: OpenState = {
    canCreate: ctx.projectId !== "none",
    caseIds,
    keys: o.keys ?? {},
    cols: [],
    menu,
    anchor,
    handle: bindMenu(menu, anchor, {
      signal: ctx.signal,
      onOpen: () => {
        paint(state);
        void reload(state, ctx);
      },
      onSelect: (item) => void pick(item, state, ctx, o.onDone),
    }),
  };
  bound.set(anchor, state);
  ctx.collections.list().then(
    (cols) => {
      state.cols = cols;
      if (!ctx.signal.aborted && anchor.isConnected) state.handle.open();
    },
    (err) => ctx.toast(errText(err), "err"),
  );
}

function paint(state: OpenState): void {
  state.menu.innerHTML = menuItemsHTML(
    collectionsMenuEntries(state.cols, state.caseIds, state.canCreate),
  );
}

async function reload(state: OpenState, ctx: TestsCtx): Promise<void> {
  let cols: Collection[];
  try {
    cols = await ctx.collections.list();
  } catch {
    return;
  }
  if (cols === state.cols || !state.handle.isOpen()) return;
  state.cols = cols;
  const focused = document.activeElement?.getAttribute(COL_ATTR);
  paint(state);
  floatAt(state.menu, state.anchor.getBoundingClientRect());
  const again = focused
    ? [...state.menu.querySelectorAll<HTMLElement>(`[${COL_ATTR}]`)].find(
        (el) => el.getAttribute(COL_ATTR) === focused,
      )
    : undefined;
  (again ?? state.menu.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
}

async function pick(
  item: HTMLElement,
  state: OpenState,
  ctx: TestsCtx,
  onDone: (() => void) | undefined,
): Promise<void> {
  const caseIds = state.caseIds;
  if (item.hasAttribute(NEW_ATTR)) {
    ctx.go({ tab: "collections" }, { handoff: { newCollection: { caseIds } } });
    return;
  }
  const c = state.cols.find((x) => x.id === item.getAttribute(COL_ATTR));
  if (!c || c.mode === "all") return;
  let res: MembershipResult;
  try {
    res = await ctx.collections.setMembership(membershipBody(c, caseIds));
  } catch (err) {
    ctx.toast(errText(err), "err");
    return;
  }
  onDone?.();
  ctx.undoToast(membershipToast(c, res, state.keys), async () => {
    await ctx.collections.setMembership(res.undo);
    onDone?.();
  });
}

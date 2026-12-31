import { t } from "../i18n";
import type { Stage, TaskType } from "./stages";
import { taskTypeOf } from "./stages";
import {
  buttonHTML,
  columnEl,
  esc,
  glyphHTML,
  menuItemsHTML,
  tabsHTML,
  tagHTML,
  type ColumnMode,
  type MenuEntry,
  type TagOptions,
} from "./ui";

export interface BoardTask {
  id: string;
  title: string;
  stage: string;
  type_id?: string;
  project_ids?: string[];
  stage_assignments?: Record<string, string>;
}

export function pickBoardID(
  known: Array<{ id: string }>,
  opts: { fromURL?: string | null; remembered?: string | null; fallback?: string },
): string {
  const known_ = (id?: string | null): string | null =>
    id && known.some((b) => b.id === id) ? id : null;
  const fallback = opts.fallback ?? "";
  const first = known[0]?.id ?? "";
  return (known_(opts.fromURL) ?? known_(opts.remembered) ?? fallback) || first || "default";
}

export function matchesTypeFilter(filter: Set<string>, typeID?: string): boolean {
  return filter.size === 0 || filter.has(typeID ?? "");
}

export const ID_SEARCH_MIN = 4;

export function matchesTaskSearch(
  query: string,
  fields: { title: string; projectNames: string[]; agent?: string; id?: string },
): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const id = (fields.id ?? "").toLowerCase();
  if (id) {
    const hash = q.startsWith("#");
    const prefix = hash ? q.slice(1) : q;
    if (prefix && (hash || prefix.length >= ID_SEARCH_MIN) && id.startsWith(prefix)) return true;
  }
  if (fields.title.toLowerCase().includes(q)) return true;
  if (fields.projectNames.some((n) => n.toLowerCase().includes(q))) return true;
  return (fields.agent ?? "").toLowerCase().includes(q);
}

export interface WipCounts {
  open: number;
  inProgress: number;
  needsReview: number;
}

export function wipCounts(
  tasks: Array<{ stage: string }>,
  stageOf: (id: string) => Stage | undefined,
): WipCounts {
  const counts: WipCounts = { open: 0, inProgress: 0, needsReview: 0 };
  for (const task of tasks) {
    const info = stageOf(task.stage);
    if (info?.terminal) continue;
    counts.open++;
    if (info?.wip_group === "work") counts.inProgress++;
    if (info?.wip_group === "review") counts.needsReview++;
  }
  return counts;
}

export function columnCount(visible: number, total: number): string {
  return visible === total ? String(visible) : `${visible}/${total}`;
}

export function columnEmptyLabel(total: number, stageLabel: string): string {
  return total === 0
    ? t("lib.board.empty.stage", { stage: stageLabel })
    : t("lib.board.empty.filtered");
}

export function wipStatsHTML(c: WipCounts): string {
  const stat = (n: number, text: string) =>
    `<span>${esc(text).replace(String(n), "<strong>$&</strong>")}</span>`;
  return (
    stat(c.open, t("lib.board.stats.open", { count: c.open })) +
    stat(c.inProgress, t("lib.board.stats.in_progress", { count: c.inProgress })) +
    stat(c.needsReview, t("lib.board.stats.to_review", { count: c.needsReview }))
  );
}

export const COL_W_DEFAULT = 264;
export const COL_W_MIN = 190;
export const COL_W_MAX = 640;

export function clampColumnWidth(w: number): number {
  return Math.max(COL_W_MIN, Math.min(COL_W_MAX, Math.round(w)));
}

export function parseColumnWidths(raw: string | null): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function withColumnWidth(
  widths: Record<string, number>,
  stageID: string,
  w: number | null,
): Record<string, number> {
  if (w !== null) return { ...widths, [stageID]: w };
  const { [stageID]: _dropped, ...rest } = widths;
  return rest;
}

export function boardColumnEl(s: Stage, mode: ColumnMode = {}): HTMLElement {
  return columnEl({
    label: s.label,
    color: s.color,
    count: 0,
    fold: true,
    scroll: true,
    resize: { label: t("tasks.board.resize_column"), title: t("tasks.hints.drag_to_resize") },
    ...mode,
    attrs: { "data-stage": s.id },
    bodyHTML: `<div class="col-list"></div>${buttonHTML({
      label: t("lib.board.buttons.new_task"),
      icon: "plus",
      variant: "ghost",
      size: "sm",
      attrs: { "data-add-stage": s.id },
    })}`,
  });
}

export function columnStripLabel(label: string, count: number): string {
  return t("lib.board.columns.unfold", { column: label, count });
}

export function stageTabsHTML(
  stages: Array<{ id: string; label: string; color?: string }>,
  counts: Record<string, number>,
  active: string,
): string {
  return tabsHTML({
    variant: "pill",
    label: t("tasks.toolbar.stages"),
    idPrefix: "stage-",
    active,
    items: stages.map((s) => ({
      id: s.id,
      label: s.label,
      dot: true,
      dotColor: s.color,
      count: counts[s.id] ?? 0,
    })),
  });
}

export function typeIconHTML(types: TaskType[], typeID: string | undefined): string {
  const tt = taskTypeOf(types, typeID);
  if (!tt) return "";
  return glyphHTML({
    icon: tt.icon ? `tt-${tt.icon}` : undefined,
    size: "sm",
    color: tt.color,
    label: tt.label,
  });
}

export function typeTagHTML(
  types: TaskType[],
  typeID: string | undefined,
  opts: Pick<TagOptions, "size" | "cls" | "attrs"> = {},
): string {
  const tt = taskTypeOf(types, typeID);
  if (!tt) return "";
  return tagHTML(tt.label, {
    ...opts,
    inline: true,
    color: tt.color,
    icon: tt.icon ? `tt-${tt.icon}` : undefined,
    dot: !tt.icon,
  });
}

export function typeFilterLabel(types: TaskType[], active: string[]): string {
  if (active.length === 0) return t("lib.board.filters.type_all");
  if (active.length === 1) {
    const id = active[0];
    const label = id === "" ? t("lib.board.labels.untyped") : taskTypeOf(types, id)?.label;
    return t("lib.board.filters.type_one", { type: label ?? id });
  }
  return t("lib.board.filters.type_many", { count: active.length });
}

export function typeFilterItemsHTML(types: TaskType[], active: string[]): string {
  const item = (id: string, label: string, icon: string, color: string): MenuEntry => ({
    title: label,
    role: "menuitemcheckbox",
    checked: active.includes(id),
    keepOpen: true,
    leadHTML: icon ? glyphHTML({ icon: `tt-${icon}`, color }) : undefined,
    indent: !icon,
    attrs: { "data-type": id },
  });
  return menuItemsHTML([
    ...types.map((tt) => item(tt.id, tt.label, tt.icon ?? "", tt.color ?? "")),
    item("", t("lib.board.labels.untyped"), "", ""),
  ]);
}

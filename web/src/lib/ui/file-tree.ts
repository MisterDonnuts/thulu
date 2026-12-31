import { deltaHTML, type DeltaOptions } from "./delta";
import { attrsHTML, esc, type Attrs } from "./dom";
import { icoSvg } from "./icon";

export type FileChange = "A" | "M" | "D";

const CHANGES = new Set<string>(["A", "M", "D"]);

export function fileChangeAttrs(change: FileChange): Attrs {
  if (!CHANGES.has(change)) throw new Error(`file-tree: no change "${change}"`); // i18n-ignore a programming error
  return { class: "file-change", "data-change": change, "aria-hidden": "true" };
}

export function fileChangeHTML(change: FileChange): string {
  return `<span${attrsHTML(fileChangeAttrs(change))}>${change}</span>`;
}

export interface FileTreeRow {
  name: string;
  depth?: number;
  open?: boolean;
  change?: FileChange;
  mark?: string;
  done?: boolean;
  current?: boolean;
  title?: string;
  added?: string;
  deleted?: string;
  attrs?: Attrs;
}

export function fileTreeRowAttrs(row: FileTreeRow): Attrs {
  const folder = row.open !== undefined;
  if (folder === (row.change !== undefined))
    throw new Error("file-tree: a row is a folder or a file"); // i18n-ignore a programming error
  const depth = row.depth ?? 0;
  if (!Number.isInteger(depth) || depth < 0) throw new Error(`file-tree: bad depth ${depth}`); // i18n-ignore a programming error
  return {
    type: "button",
    class: [
      "file-tree-row",
      folder && "file-tree-folder",
      row.change === "D" && "file-tree-gone",
      row.done && "file-tree-done",
    ]
      .filter(Boolean)
      .join(" "),
    title: row.title,
    "aria-expanded": folder ? String(row.open) : undefined,
    "aria-current": row.current ? "true" : undefined,
    style: depth ? `--file-tree-depth: ${depth}` : undefined,
  };
}

export function fileTreeDelta(row: FileTreeRow): DeltaOptions | null {
  const { added, deleted } = row;
  return added || deleted ? { added, deleted, size: "xs" } : null;
}

export function fileTreeRowHTML(row: FileTreeRow): string {
  const own = fileTreeRowAttrs(row);
  const lead = row.change
    ? fileChangeHTML(row.change)
    : icoSvg("chevron-right", { size: "sm", cls: "file-tree-caret" });
  const mark = row.mark ? icoSvg(row.mark, { size: "sm", cls: "file-tree-mark" }) : "";
  const delta = fileTreeDelta(row);
  return (
    `<button${attrsHTML(own)}${attrsHTML(row.attrs)}>${lead}` +
    `<span class="file-tree-name"><span class="file-tree-text">${esc(row.name)}</span>${mark}</span>` +
    `${delta ? deltaHTML(delta) : ""}</button>`
  );
}

export function fileTreeRowsHTML(rows: readonly FileTreeRow[]): string {
  return rows.map(fileTreeRowHTML).join("");
}

export interface FileTreeLook {
  pop?: boolean;
  cls?: string;
}

export function fileTreeClasses(look: FileTreeLook = {}): string {
  return ["file-tree", look.pop && "file-tree-pop", look.cls].filter(Boolean).join(" ");
}

export interface FileTreeOptions extends FileTreeLook {
  html?: string;
  hidden?: boolean;
  id?: string;
  attrs?: Attrs;
}

export function fileTreeHTML(rows: readonly FileTreeRow[], o: FileTreeOptions = {}): string {
  const own: Attrs = { id: o.id, class: fileTreeClasses(o), hidden: o.hidden };
  return `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${o.html ?? fileTreeRowsHTML(rows)}</div>`;
}

export function setFileTreeCurrent(
  root: ParentNode,
  isCurrent: (row: HTMLElement) => boolean,
): void {
  for (const row of root.querySelectorAll<HTMLElement>(".file-tree-row[aria-current]")) {
    row.removeAttribute("aria-current");
  }
  for (const row of root.querySelectorAll<HTMLElement>(".file-tree-row")) {
    if (isCurrent(row)) row.setAttribute("aria-current", "true");
  }
}

export interface FileLegendItem {
  label: string;
  change?: FileChange;
  mark?: string;
}

export function fileLegendHTML(items: readonly FileLegendItem[]): string {
  const parts = items.map((item) => {
    const sign = item.change
      ? fileChangeHTML(item.change)
      : item.mark
        ? icoSvg(item.mark, { size: "sm", cls: "file-tree-mark" })
        : "";
    return `<span>${sign}${esc(item.label)}</span>`;
  });
  return `<div class="file-legend">${parts.join("")}</div>`;
}

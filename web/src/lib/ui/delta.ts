import { attrsHTML, esc, type Attrs } from "./dom";

export type DeltaSize = "xs" | "sm" | "md";
export type DeltaBox = "added" | "deleted" | "none";

const SIZES = new Set<string>(["xs", "sm", "md"]);
const BOXES = new Set<string>(["added", "deleted", "none"]);

export function deltaClasses(size: DeltaSize = "sm", cls?: string): string {
  if (!SIZES.has(size)) throw new Error(`delta: no size "${size}"`); // i18n-ignore a programming error
  return ["delta", size !== "sm" && `delta-${size}`, cls].filter(Boolean).join(" ");
}

export function deltaBox(box: DeltaBox): DeltaBox {
  if (!BOXES.has(box)) throw new Error(`delta: no box "${box}"`); // i18n-ignore a programming error
  return box;
}

export interface DeltaOptions {
  added?: string;
  deleted?: string;
  boxes?: readonly DeltaBox[];
  size?: DeltaSize;
  id?: string;
  cls?: string;
  attrs?: Attrs;
}

export function deltaHTML(o: DeltaOptions): string {
  const own: Attrs = { id: o.id, class: deltaClasses(o.size, o.cls) };
  const boxes = o.boxes?.length
    ? `<span class="delta-boxes" aria-hidden="true">${o.boxes
        .map((b) => `<i data-box="${deltaBox(b)}"></i>`)
        .join("")}</span>`
    : "";
  return (
    `<span${attrsHTML(own)}${attrsHTML(o.attrs)}>` +
    (o.added ? `<span class="delta-added">${esc(o.added)}</span>` : "") +
    (o.deleted ? `<span class="delta-deleted">${esc(o.deleted)}</span>` : "") +
    `${boxes}</span>`
  );
}

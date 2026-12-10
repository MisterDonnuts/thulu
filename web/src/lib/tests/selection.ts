// Checkbox selection over rows, with a tri-state box per group. Hidden rows stay selected.

export class Selection {
  private picked = new Set<string>();

  constructor(private onChange: () => void) {}

  has(id: string): boolean {
    return this.picked.has(id);
  }

  toggle(id: string): void {
    if (this.picked.has(id)) this.picked.delete(id);
    else this.picked.add(id);
    this.onChange();
  }

  clear(): void {
    if (!this.picked.size) return;
    this.picked.clear();
    this.onChange();
  }

  get size(): number {
    return this.picked.size;
  }

  ids(): string[] {
    return [...this.picked];
  }

  // Over the visible ids of one group.
  groupState(ids: string[]): "all" | "some" | "none" {
    if (!ids.length) return "none";
    const n = ids.filter((id) => this.picked.has(id)).length;
    if (n === 0) return "none";
    return n === ids.length ? "all" : "some";
  }

  // All in: take them out. Otherwise add the missing ones.
  toggleGroup(ids: string[]): void {
    if (!ids.length) return;
    if (this.groupState(ids) === "all") for (const id of ids) this.picked.delete(id);
    else for (const id of ids) this.picked.add(id);
    this.onChange();
  }
}

// A group box drawn with data-tp-ind is "some": HTML has no attribute for it, so set it here
// after every redraw.
export function applyIndeterminate(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLInputElement>("input[data-tp-ind]")) {
    el.indeterminate = true;
  }
}

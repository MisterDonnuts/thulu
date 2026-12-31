export function unsentText(now: string, sent: string): string {
  const text = now.trimStart();
  return text.startsWith(sent) ? text.slice(sent.length).trimStart() : now;
}

export class PendingFiles<F extends { id: string }> {
  private byTask = new Map<string, F[]>();

  of(taskID: string): F[] {
    return this.byTask.get(taskID) ?? [];
  }

  add(taskID: string, file: F): void {
    this.byTask.set(taskID, [...this.of(taskID), file]);
  }

  drop(taskID: string, ids: string[]): void {
    const left = this.of(taskID).filter((f) => !ids.includes(f.id));
    if (left.length) this.byTask.set(taskID, left);
    else this.byTask.delete(taskID);
  }
}

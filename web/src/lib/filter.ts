export function matchesQuery(query: string, fields: Array<string | undefined | null>): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return fields.some((f) => (f ?? "").toLowerCase().includes(q));
}

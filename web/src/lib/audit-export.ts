export function auditExportParams(format: "csv" | "json", kind: string): URLSearchParams {
  const params = new URLSearchParams({ format });
  if (kind) params.set("kind", kind);
  return params;
}

export function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = /filename\*=(?:UTF-8'')?["']?([^"';]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      return star[1];
    }
  }
  const plain = /filename=["']?([^"';]+)/i.exec(header);
  return plain?.[1] ?? fallback;
}

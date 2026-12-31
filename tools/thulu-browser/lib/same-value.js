
export function sameValue(a, b) {
  const norm = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return String(a ?? "") === String(b ?? "") || (norm(a) !== "" && norm(a) === norm(b));
}

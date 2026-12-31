const wild = (s) => s === "*" || s.startsWith(":") || (s.startsWith("{") && s.endsWith("}"));
const segments = (p) => String(p ?? "").replace(/^\/+|\/+$/g, "").split("/");

export function pathMatches(template, path) {
  const want = segments(template);
  const got = segments(path);
  return want.length === got.length && want.every((w, i) => wild(w) || w === got[i]);
}

export function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

export function flowsAt(library, url) {
  const path = pathOf(url);
  const all = Object.entries(library?.flows ?? {}).map(([name, flow]) => ({ name, ...flow }));
  return [...all.filter((f) => f.start && pathMatches(f.start, path)), ...all.filter((f) => !f.start)];
}

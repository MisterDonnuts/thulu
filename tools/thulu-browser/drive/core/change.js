const MAX = 4;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
const keyOf = (e) => `${e.role}|${e.name}|${e.near ?? ""}|${e.place ?? ""}`;
const nameOf = (e) => `${e.role}${e.name ? ` "${cut(e.name, 40)}"` : ""}${e.near ? ` near "${cut(e.near, 40)}"` : ""}${e.place ? ` ${e.place}` : ""}`; // i18n-ignore text the executor reads
const PASSING = new Set(["focused", "covered"]);

function byKey(list) {
  const map = new Map();
  for (const e of list) map.set(keyOf(e), [...(map.get(keyOf(e)) ?? []), e]);
  return map;
}

function turned(a, b) {
  const out = [];
  if ((a.icon ?? "") !== (b.icon ?? "")) out.push(`icon "${a.icon ?? ""}" is now "${b.icon ?? ""}"`); // i18n-ignore text the executor reads
  if ((a.value ?? "") !== (b.value ?? "")) out.push(`value "${cut(a.value ?? "", 30)}" is now "${cut(b.value ?? "", 30)}"`); // i18n-ignore text the executor reads
  const states = (e) => e.states.filter((s) => !PASSING.has(s)).join(", ");
  if (states(a) !== states(b)) out.push(`${states(a) || "plain"} is now ${states(b) || "plain"}`); // i18n-ignore text the executor reads
  return out;
}

function textChange(before, after) {
  const a = before.split(" ");
  const b = after.split(" ");
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const was = a.slice(i, a.length - j).join(" ");
  const is = b.slice(i, b.length - j).join(" ");
  if (!was && !is) return "";
  if (!was) return `new text "${cut(is, 120)}"`; // i18n-ignore text the executor reads
  if (!is) return `text gone "${cut(was, 80)}"`; // i18n-ignore text the executor reads
  return `text "${cut(was, 60)}" is now "${cut(is, 100)}"`; // i18n-ignore text the executor reads
}

export function pageChange(before, after) {
  if (!before || !after || before.url !== after.url) return "";
  const was = byKey(before.elements);
  const is = byKey(after.elements);
  const changed = [];
  const added = [];
  const gone = [];
  for (const [k, list] of is) {
    const old = was.get(k) ?? [];
    list.forEach((e, i) => {
      if (!old[i]) added.push(e);
      else for (const d of turned(old[i], e)) changed.push(`${nameOf(e)}: ${d}`);
    });
  }
  for (const [k, list] of was) gone.push(...list.slice((is.get(k) ?? []).length));
  const parts = [];
  if (changed.length) parts.push(changed.slice(0, MAX).join("; "));
  const text = textChange(before.text, after.text);
  if (text) parts.push(text);
  const names = (l) => l.filter((e) => e.name).slice(0, MAX).map((e) => `"${cut(e.name, 30)}"`).join(", ");
  if (names(added)) parts.push(`new on the page: ${names(added)}`); // i18n-ignore text the executor reads
  if (names(gone)) parts.push(`no longer on the page: ${names(gone)}`); // i18n-ignore text the executor reads
  return parts.length ? ` → the page changed: ${parts.join("; ")}` : ""; // i18n-ignore text the executor reads
}

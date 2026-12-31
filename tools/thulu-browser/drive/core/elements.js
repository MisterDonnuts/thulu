export function describe(el) {
  let d = `${el.role}`;
  if (el.name) d += ` "${el.name}"`;
  if (el.placeholder && el.placeholder !== el.name) d += ` placeholder="${el.placeholder}"`;
  if (el.type && el.tag === "input" && !["text", "submit", "button"].includes(el.type)) d += ` type=${el.type}`;
  if (el.value) d += ` value="${el.value.length > 60 ? `${el.value.slice(0, 60)}…` : el.value}"`;
  if (el.href) d += ` → ${el.href}`;
  if (el.icon) d += ` showing the icon "${el.icon}"`; // i18n-ignore text the executor reads
  if (el.marked) d += ` marked "${el.marked}"`; // i18n-ignore text the executor reads
  if (el.options?.length) d += ` options=[${el.options.slice(0, 12).join(" | ")}${el.options.length > 12 ? " | …" : ""}]`;
  if (el.states.length) d += ` (${el.states.join(", ")})`;
  if (el.near) d += ` near "${el.near}"`; // i18n-ignore text the executor reads
  if (el.place) d += ` ${el.place}`;
  if (!el.inView) d += el.above ? " (scrolled past, above)" : " (below the fold)"; // i18n-ignore text the executor reads
  return d;
}

export function fingerprint(obs) {
  const states = (e) => e.states.filter((x) => x !== "focused" && x !== "covered").join(",");
  const els = obs.elements.map((e) => `${e.role}|${e.name}|${e.value}|${e.icon ?? ""}|${states(e)}`).join("\n");
  let h = 0;
  const s = `${obs.url}\n${els}\n${obs.text.slice(0, 600)}`;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export const reads = (e) => describe({ ...e, states: e.states.filter((s) => s !== "focused") });

export const standing = (e) => [e.role, e.name.replace(/\d+/g, "#"), e.icon ?? "", e.place ?? "", e.kind, // i18n-ignore compared, never shown
  ...e.states.filter((s) => !["focused", "covered"].includes(s))].join("|");

export function keyIn(elements, id) {
  const el = elements.find((e) => e.id === id);
  if (!el) return null;
  const same = elements.filter((e) => reads(e) === reads(el));
  return `${reads(el)} #${same.indexOf(el)}`;
}

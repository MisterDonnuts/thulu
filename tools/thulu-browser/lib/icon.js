
export function iconOf(el) {
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const tidy = (v) => String(v || "").split("/").pop().replace(/\.(svg|png|webp|gif|jpe?g).*$/i, "").replace(/[-_]+/g, " ").trim().toLowerCase();
  for (const n of [el, ...el.querySelectorAll("*")].slice(0, 40)) {
    const tag = n.tagName.toLowerCase();
    const cls = String(n.className?.baseVal ?? n.className ?? "");
    let icon = "";
    if (tag === "ion-icon") icon = tidy(n.getAttribute("name") || n.getAttribute("src") || n.name || n.src || n.icon);
    else if (tag === "use") icon = tidy((n.getAttribute("href") || n.getAttribute("xlink:href") || "").split("#").pop());
    else if (tag === "title" && n.closest("svg")) icon = clean(n.textContent).toLowerCase();
    else if (tag === "img" && n.getBoundingClientRect().width <= 64) icon = clean(n.alt).toLowerCase() || tidy(n.getAttribute("src"));
    else if (n.getAttribute("data-icon")) icon = tidy(n.getAttribute("data-icon"));
    else {
      const m = cls.match(/(?:^|\s)(?:fa|bi|icon|glyphicon|mdi|lucide|ti|ri)-(?!solid|regular|brands|fw|lg|xs|sm|[0-9]x|stack)([a-z][a-z0-9-]+)/);
      if (m) icon = tidy(m[1]);
    }
    if (/^[\p{L}][\p{L}\d ]{1,39}$/u.test(icon) && !/[a-f0-9]{8,}/.test(icon)) return icon;
  }
  return "";
}

export const turning = (icon) => String(icon ?? "").match(/\b(?:play|pause|resume|stop|mute|unmute)\b/i)?.[0].toLowerCase() ?? "";

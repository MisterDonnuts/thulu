export function elementAt(page, at) {
  return page.evaluate(({ x, y }) => {
    let el = document.elementFromPoint(x, y);
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (!el || el === document.documentElement || el === document.body) return null;
    const ACTS = "a,button,input,select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=option],[role=menuitem],[role=slider]"; // i18n-ignore selectors
    const target = el.closest(ACTS) ?? el;
    const short = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    const nameOf = (n) => {
      const by = n.getAttribute("aria-labelledby");
      const labelled = by ? by.split(/\s+/).map((id) => n.getRootNode().getElementById?.(id)?.textContent ?? "").join(" ") : "";
      return short(n.getAttribute("aria-label")) || short(labelled) || short(n.labels?.[0]?.textContent)
        || short(n.getAttribute("alt")) || short(n.getAttribute("placeholder")) || short(n.getAttribute("title"))
        || (n.matches("input,textarea,select") ? "" : short(n.innerText)) || short(n.querySelector("img[alt]")?.getAttribute("alt"));
    };
    let named = target;
    while (named && !nameOf(named) && named.parentElement && named.parentElement !== document.body) named = named.parentElement;
    const name = nameOf(named ?? target);
    const twins = name ? [...target.getRootNode().querySelectorAll(ACTS)].filter((n) => n !== target && !n.contains(target) && !target.contains(n) && nameOf(n) === name) : [];
    let within = "";
    if (twins.length) {
      let card = target;
      while (card.parentElement && !twins.some((n) => card.parentElement.contains(n))) card = card.parentElement;
      const heading = card.querySelector("h1,h2,h3,h4,h5,h6,[role=heading]");
      const lines = String(card.innerText ?? "").split("\n").map(short);
      within = short(heading?.textContent) || short(card.getAttribute("aria-label")) || lines.find((l) => l && l !== name) || "";
      if (within === name) within = "";
    }
    const r = target.getBoundingClientRect();
    return { name, within, role: target.getAttribute("role") || target.tagName.toLowerCase(),
      box: { x: r.left, y: r.top, width: r.width, height: r.height } };
  }, at);
}

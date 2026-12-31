
import { LIVE_REDACT_BASE } from "../../lib/live-redact.js";

const drawers = new WeakMap();

function boxesOf(page, secret) {
  return page.evaluate((secret) => {
    const marks = [];
    const hidden = [];
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
    const walk = (root) => {
      for (const el of root.querySelectorAll("*")) {
        if (el.matches(secret)) hidden.push(rect(el));
        const id = el.getAttribute("data-thulu-id");
        if (id) {
          const r = rect(el);
          const cx = r.x + r.w / 2;
          const cy = r.y + r.h / 2;
          if (r.w >= 2 && r.h >= 2 && r.y + r.h > 0 && r.y < innerHeight && r.x + r.w > 0 && r.x < innerWidth) {
            const hit = el.getRootNode().elementFromPoint?.(cx, cy);
            const host = el.getRootNode().host;
            if (!hit || el === hit || el.contains(hit) || hit.contains(el) || host === hit || hit.closest("label")?.control === el) marks.push({ id, ...r });
          }
        }
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return { marks, hidden, width: innerWidth, height: innerHeight };
  }, secret);
}

export async function elementBoxes(page, ids) {
  const { marks } = await boxesOf(page, LIVE_REDACT_BASE.join(","));
  return Object.fromEntries(marks.filter((m) => ids.includes(m.id))
    .map(({ id, x, y, w, h }) => [id, { x, y, width: w, height: h }]));
}

async function drawerOf(browser) {
  const open = drawers.get(browser);
  if (open && !open.isClosed()) return open;
  const page = await (await browser.newContext()).newPage();
  drawers.set(browser, page);
  return page;
}

export async function labelledShot(page, { maxSide = 960, quality = 75, redact = [] } = {}) {
  const browser = page.context().browser();
  if (!browser) return null;
  const { marks, hidden, width, height } = await boxesOf(page, [...LIVE_REDACT_BASE, ...redact].join(","));
  const raw = await page.screenshot({ type: "jpeg", quality: 90, scale: "css", timeout: 5000 });
  const drawer = await drawerOf(browser);
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const data = await drawer.evaluate(async ({ raw, marks, hidden, scale, quality }) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${raw}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const g = canvas.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    g.fillStyle = "#777";
    for (const b of hidden) g.fillRect(b.x * scale, b.y * scale, b.w * scale, b.h * scale);
    const COLORS = ["#d00000", "#0050d0", "#007a2f", "#8a00b8", "#b35900", "#00707a"];
    g.font = "bold 12px Arial, sans-serif"; // i18n-ignore a canvas font
    g.textBaseline = "top";
    g.lineWidth = 1.5;
    const placed = [];
    const apart = (r, p) => r.x + r.w <= p.x || p.x + p.w <= r.x || r.y + r.h <= p.y || p.y + p.h <= r.y;
    const fits = (r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= canvas.width && r.y + r.h <= canvas.height && placed.every((p) => apart(r, p));
    const boxes = marks.map((b, i) => ({ id: b.id, color: COLORS[i % COLORS.length], x: b.x * scale, y: b.y * scale, w: b.w * scale, h: b.h * scale }));
    for (const b of boxes) {
      g.strokeStyle = b.color;
      g.strokeRect(b.x, b.y, b.w, b.h);
    }
    for (const b of boxes) {
      const w = g.measureText(b.id).width + 4;
      const h = 13;
      const spots = [[b.x, b.y - h], [b.x, b.y + b.h], [b.x + b.w - w, b.y - h], [b.x + b.w, b.y], [b.x - w, b.y], [b.x, b.y], [b.x + b.w - w, b.y]]
        .filter(([x, y]) => fits({ x, y, w, h }));
      const clear = ([x, y]) => boxes.every((o) => o === b || apart({ x, y, w, h }, o) || (o.w > b.w * 2 && o.h > b.h * 1.5));
      const [x, y] = spots.find(clear) ?? spots[0] ?? [Math.max(0, b.x), Math.max(0, b.y)];
      placed.push({ x, y, w, h });
      g.fillStyle = b.color;
      g.fillRect(x, y, w, h);
      g.fillStyle = "#fff";
      g.fillText(b.id, x + 2, y + 1);
    }
    return { url: canvas.toDataURL("image/jpeg", quality), width: canvas.width, height: canvas.height };
  }, { raw: raw.toString("base64"), marks, hidden, scale, quality: quality / 100 });
  return { format: "jpg", data_base64: data.url.split(",")[1], width: data.width, height: data.height, labels: marks.length };
}

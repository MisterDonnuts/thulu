import { dialogsSince } from "../../lib/dialogs.js";
import { keyIn, standing } from "../core/elements.js";
import { execute, notKept } from "./execute.js";
import { domMoved, readMessages, refusedSince, requestedSince, settle as settlePage, trackRequests, watchMessages, wroteSince } from "./feedback.js";
import { observe } from "./observe.js";
import { elementBoxes, labelledShot } from "./shot.js";

export function webSurface({ page, actions, settle = settlePage, shot = labelledShot, trialMs }) {
  return {
    observe: (opts) => observe(page(), opts),
    settle: () => settle(page()),
    where: () => page().url(),
    shot: () => shot(page()),
    boxes: (ids) => elementBoxes(page(), ids),
    readAgain: (obs, id) => readAgain(page(), obs, id),
    act: (action, ctx) => execute(page(), action, { ...ctx, actions, trialMs }),
    notKept: (fills) => notKept(page(), fills),
    wrote: (since) => wroteSince(page(), since),
    wait: (ms, label) => (label && actions.wait ? actions.wait(ms, label) : page().waitForTimeout(ms)),
    async watch() {
      const p = page();
      const from = p.url();
      const since = Date.now();
      trackRequests(p);
      await watchMessages(p);
      return {
        async end(act) {
          const now = page();
          return {
            where: now.url(),
            moved: act.ok && act.kind !== "fill" ? await domMoved(now) : null,
            requested: requestedSince(p, since),
            wrote: wroteSince(p, since),
            said: await readMessages(now),
            refused: refusedSince(p, since),
            dialogs: dialogsSince(p, since),
            left: now.url() !== from,
          };
        },
      };
    },
  };
}

async function readAgain(page, obs, id) {
  const el = obs.elements.find((e) => e.id === id);
  if (!el) return { obs, el };
  const handle = await page.$(`[data-thulu-id="${id}"]`).catch(() => null);
  const now = await observe(page, { maxText: 0 });
  const mark = await handle?.evaluate((n) => (n.isConnected ? n.getAttribute("data-thulu-id") : null)).catch(() => null);
  const same = now.elements.find((e) => e.id === mark) ?? now.elements.find((e) => keyIn(now.elements, e.id) === keyIn(obs.elements, id));
  return same && standing(same) === standing(el) ? { obs: now, el: same } : null;
}

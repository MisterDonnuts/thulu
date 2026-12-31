interface Spot {
  top: number;
  left: number;
}

const kept = new Map<string, Map<string, Spot>>();

export function keepScroll(key: string, boxes: Iterable<readonly [string, Element]>): void {
  const spots = new Map<string, Spot>();
  for (const [name, el] of boxes) {
    if (el.scrollTop || el.scrollLeft) spots.set(name, { top: el.scrollTop, left: el.scrollLeft });
  }
  kept.set(key, spots);
}

export function restoreScroll(key: string, boxes: Iterable<readonly [string, Element]>): void {
  const spots = kept.get(key);
  if (!spots) return;
  for (const [name, el] of boxes) {
    const spot = spots.get(name);
    if (!spot) continue;
    el.scrollTop = spot.top;
    el.scrollLeft = spot.left;
  }
  kept.delete(key);
}

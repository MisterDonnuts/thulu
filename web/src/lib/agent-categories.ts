export const CATEGORY_NAME_MAX = 60;

export interface AgentCategory {
  id: string;
  name: string;
  position: number;
}

export interface AgentCategories {
  categories: AgentCategory[];
  agents: Record<string, string>;
}

export const NO_CATEGORIES: AgentCategories = { categories: [], agents: {} };

export interface AgentGroup<T> {
  id: string;
  name: string;
  items: T[];
}

export function categoriesOf(raw: Partial<AgentCategories> | null | undefined): AgentCategories {
  return {
    categories: [...(raw?.categories ?? [])].sort((a, b) => a.position - b.position),
    agents: { ...(raw?.agents ?? {}) },
  };
}

export function groupAgents<T extends { name: string }>(
  items: T[],
  cats: AgentCategories,
  uncategorized: string,
  searching: boolean,
): Array<AgentGroup<T>> {
  const known = new Set(cats.categories.map((c) => c.id));
  const groups: Array<AgentGroup<T>> = cats.categories.map((c) => ({
    id: c.id,
    name: c.name,
    items: [],
  }));
  const byId = new Map(groups.map((g) => [g.id, g]));
  const rest: AgentGroup<T> = { id: "", name: uncategorized, items: [] };
  for (const it of items) {
    const id = cats.agents[it.name];
    (id && known.has(id) ? (byId.get(id) ?? rest) : rest).items.push(it);
  }
  return [...groups, rest].filter((g) => g.items.length > 0 || (!searching && g.id !== ""));
}

export function categoryOf(cats: AgentCategories, agent: string): AgentCategory | undefined {
  const id = cats.agents[agent];
  return cats.categories.find((c) => c.id === id);
}

export function moveCategory(cats: AgentCategory[], id: string, step: -1 | 1): string[] | null {
  const ids = cats.map((c) => c.id);
  const at = ids.indexOf(id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= ids.length) return null;
  [ids[at], ids[to]] = [ids[to], ids[at]];
  return ids;
}

export function cleanCategoryName(raw: string): string {
  return raw.trim().split(/\s+/).filter(Boolean).join(" ");
}

const FOLDED_KEY = "agents.folded-categories";

export function loadFolded(storage: Pick<Storage, "getItem"> | undefined, ws: string): Set<string> {
  try {
    const all = JSON.parse(storage?.getItem(FOLDED_KEY) ?? "{}") as Record<string, unknown>;
    const mine = all[ws];
    return new Set(
      Array.isArray(mine) ? mine.filter((x): x is string => typeof x === "string") : [],
    );
  } catch {
    return new Set();
  }
}

export function saveFolded(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  ws: string,
  folded: Set<string>,
): void {
  if (!storage) return;
  let all: Record<string, unknown>;
  try {
    all = JSON.parse(storage.getItem(FOLDED_KEY) ?? "{}") as Record<string, unknown>;
  } catch {
    all = {};
  }
  all[ws] = [...folded];
  try {
    storage.setItem(FOLDED_KEY, JSON.stringify(all));
  } catch {
    return;
  }
}

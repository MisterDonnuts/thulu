import { t } from "../../../i18n";
import { DEV_MODE_AUTHOR } from "../../activity";
import { envLabel } from "../../evidence-view";
import {
  getSummary,
  listBatches,
  listEnvironments,
  type Batch,
  type BatchWhere,
  type BatchesResponse,
  type SquareKind,
} from "../../tests-api";
import { tableFoot } from "../../paged";
import { badgeHTML, type BadgeTone } from "../../ui/badge";
import { emptyStateHTML } from "../../ui/empty";
import type { LogFoot } from "../../ui/log";
import { metaLineHTML } from "../../ui/meta";
import { noteHTML } from "../../ui/note";
import { panelHTML } from "../../ui/panel";
import { tableHTML, type TableColumn, type TableRow } from "../../ui/table";
import { tagHTML } from "../../ui/tag";
import { filterChipsHTML } from "../../ui/toolbar";
import { isLive, watchBatch } from "../batches";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { durationText, whenShort } from "../format";
import { loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

const WHERE: BatchWhere[] = ["all", "staging", "production", "branches"];

export function whereOf(p: URLSearchParams): BatchWhere {
  const w = p.get("where");
  return (WHERE as string[]).includes(w ?? "") ? (w as BatchWhere) : "all";
}

const KIND_TONE: Record<SquareKind, BadgeTone> = {
  ok: "ok",
  bad: "danger",
  warn: "warn",
  none: "neutral",
};

function whereLabel(w: BatchWhere): string {
  switch (w) {
    case "staging":
      return t("tests.runs.where.staging");
    case "production":
      return t("tests.runs.where.production");
    case "branches":
      return t("tests.runs.where.branches");
    case "all":
    default:
      return t("tests.runs.where.all");
  }
}

export function chipsHTML(counts: BatchesResponse["counts"], where: BatchWhere): string {
  return filterChipsHTML(
    WHERE.map((w) => ({ value: w, label: whereLabel(w), count: counts[w] })),
    where,
    { size: "md", attr: "tp-where", label: t("tests.runs.where.label") },
  );
}

export function collectionCell(b: Batch): { text?: string; html?: string } {
  if (!b.collection_id) return { text: "—" };
  if (!b.collection_name)
    return { html: noteHTML({ text: t("tests.runs.deleted_collection"), tag: "span" }) };
  return { text: b.collection_name };
}

export function whereCell(b: Batch): string[] {
  if (b.environment_kind === "sandbox" && b.source_branch)
    return [b.task_key, t("tests.runs.branch", { branch: b.source_branch })].filter(Boolean);
  return [b.environment_label];
}

export function byPerson(raw: string): string {
  const a = raw.trim();
  if (a.startsWith("agent:")) return a.slice("agent:".length) || t("tests.runs.by.someone");
  if (a.startsWith("key:")) return t("tests.runs.by.key", { name: a.slice("key:".length) });
  if (!a || a === DEV_MODE_AUTHOR || a.startsWith("user:")) return t("tests.runs.by.someone");
  return a;
}

export function batchAt(b: Batch): string {
  return b.finished_at ?? b.created_at;
}

export function byCell(b: Batch): string {
  switch (b.trigger) {
    case "deploy":
      return t("tests.runs.by.deploy", { ref: b.trigger_ref });
    case "schedule":
      return t("tests.runs.by.schedule");
    case "candidate":
      return t("tests.runs.by.candidate");
    case "library":
      return t("tests.runs.by.library");
    case "agent":
      return t("tests.runs.by.agent");
    case "recording":
      return t("tests.runs.by.recording");
    case "api":
    case "manual":
    default:
      return byPerson(b.created_by);
  }
}

export function resultHTML(b: Batch): string {
  if (isLive(b)) return badgeHTML(t("tests.runs.running"), "info", { shape: "pill", pulse: true });
  if (b.status === "canceled")
    return badgeHTML(t("tests.runs.canceled"), "neutral", { shape: "pill" });
  if (!b.total) return badgeHTML(t("tests.runs.empty_batch"), "neutral", { shape: "pill" });
  return badgeHTML(
    t("tests.summary.ratio", { passed: b.passed, total: b.total }),
    KIND_TONE[b.kind],
    { shape: "pill" },
  );
}

export function runsColumns(): TableColumn[] {
  return [
    { label: t("tests.runs.col.collection"), width: "title", strong: true },
    { label: t("tests.runs.col.where") },
    { label: t("tests.runs.col.by"), quiet: true },
    { label: t("tests.runs.col.result"), width: "shrink" },
    { label: t("tests.runs.col.when"), width: "shrink", cls: "tp-nowrap" },
    { label: t("tests.runs.col.took"), width: "shrink", num: true, cls: "tp-nowrap" },
  ];
}

export function runRow(b: Batch, now?: Date): TableRow {
  return {
    id: `tp-batch-${b.id}`,
    cells: [
      collectionCell(b),
      { html: metaLineHTML(whereCell(b), { tag: "span", inherit: true }) },
      byCell(b),
      { html: resultHTML(b) },
      whenShort(batchAt(b), now),
      durationText(b.duration_ms),
    ],
  };
}

export function runsTableHTML(batches: Batch[], now?: Date): string {
  return panelHTML({
    tag: "div",
    flush: true,
    bodyHTML: tableHTML(
      runsColumns(),
      batches.map((b) => runRow(b, now)),
      { label: t("tests.runs.table_label"), empty: t("tests.runs.no_match") },
    ),
  });
}

const STEP = 50;
const MAX = 500;

export function runsFoot(shown: number, total: number, asked: number): LogFoot {
  if (shown >= total) return {};
  if (asked >= MAX || shown < asked) return { cut: shown };
  return { left: total - shown, step: STEP };
}

export interface FilterNames {
  collections?: ReadonlyMap<string, string>;
  environments: ReadonlyMap<string, string>;
}

function firstName(...names: Array<string | undefined>): string | undefined {
  return names.find((n) => n !== undefined && n !== "");
}

export function filterTagHTML(p: URLSearchParams, batches: Batch[], names?: FilterNames): string {
  const col = p.get("collection_id");
  const env = p.get("environment_id");
  if (!col && !env) return "";
  const parts: string[] = [];
  if (col) {
    const name = firstName(
      names?.collections?.get(col),
      batches.find((b) => b.collection_id === col)?.collection_name,
    );
    const deleted =
      name === undefined &&
      (names?.collections !== undefined ||
        batches.some((b) => b.collection_id === col && !b.collection_name));
    parts.push(
      name ?? (deleted ? t("tests.runs.deleted_collection") : t("tests.runs.filter_collection")),
    );
  }
  if (env) {
    const label = firstName(
      names?.environments.get(env),
      batches.find((b) => b.environment_id === env)?.environment_label,
    );
    parts.push(label ?? t("tests.runs.filter_env"));
  }
  return tagHTML(parts.join(" · "), {
    removable: { label: t("tests.runs.filter_remove"), attrs: { "data-tp-runs-unfilter": "" } },
    cls: "tp-runs-filter",
  });
}

export function emptyRunsHTML(runs: { total: number; with_video: number; tasks: number }): string {
  return emptyStateHTML({
    size: "block",
    icon: "tt-clock",
    title: t("tests.runs.empty.title"),
    body: runs.total
      ? t("tests.runs.empty.body", {
          runs: t("tests.runs.empty.runs", { count: runs.total }),
          tasks: t("tests.runs.empty.tasks", { count: runs.tasks }),
          video: runs.with_video,
        })
      : t("tests.runs.empty.body_none"),
  });
}

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  let where = whereOf(ctx.route.params);
  let params = new URLSearchParams(ctx.route.params);
  let data: BatchesResponse | null = null;
  let names: FilterNames | undefined;
  let stale = false;
  let seq = 0;
  let limit = STEP;
  let shownKey = "";
  const gone = (): boolean => ctx.signal.aborted;
  const watching = new Set<string>();

  host.innerHTML = `<div class="tp-runs"><div class="tp-runs-top" id="tp-runs-top"></div><div id="tp-runs-body"></div></div>`;
  const top = host.querySelector<HTMLElement>("#tp-runs-top") as HTMLElement;
  const body = host.querySelector<HTMLElement>("#tp-runs-body") as HTMLElement;
  body.innerHTML = loadingHTML("rows");
  const foot = document.createElement("div");
  const drawFoot = tableFoot(foot, {
    state: () => (data ? runsFoot(data.batches.length, data.counts[where], limit) : {}),
    more: showMore,
  });
  const viewKey = (): string =>
    JSON.stringify([where, params.get("collection_id"), params.get("environment_id")]);

  function paintTop(): void {
    if (data)
      top.innerHTML = filterTagHTML(params, data.batches, names) + chipsHTML(data.counts, where);
  }

  function paint(): void {
    if (!data || shownKey !== viewKey()) return;
    paintTop();
    body.innerHTML = (stale ? staleHTML() : "") + runsTableHTML(data.batches);
    body.querySelector(".table-wrap")?.after(foot);
    drawFoot();
    for (const b of data.batches) watch(b);
  }

  function watch(b: Batch): void {
    if (!isLive(b) || watching.has(b.id)) return;
    watching.add(b.id);
    watchBatch(b.id, ctx.signal, (next) => {
      if (!data) return;
      data = {
        ...data,
        batches: data.batches.map((x) => (x.id === next.id ? { ...x, ...next } : x)),
      };
      if (!isLive(next)) watching.delete(next.id);
      paint();
    });
  }

  async function loadNames(): Promise<void> {
    const [cols, envs] = await Promise.all([
      ctx.collections.list().catch(() => null),
      listEnvironments(ctx.projectId)
        .then((r) => r.environments)
        .catch(() => []),
    ]);
    if (gone()) return;
    names = {
      collections: cols ? new Map(cols.map((c) => [c.id, c.name])) : undefined,
      environments: new Map(envs.map((e) => [e.id, envLabel(e)])),
    };
    paint();
  }

  const read = (count: number): Promise<BatchesResponse> =>
    listBatches({
      project_id: ctx.projectId,
      where,
      collection_id: params.get("collection_id") ?? undefined,
      environment_id: params.get("environment_id") ?? undefined,
      limit: count,
    });

  function show(res: BatchesResponse): void {
    data = res;
    shownKey = viewKey();
    stale = false;
    paint();
  }

  async function showMore(): Promise<void> {
    const mine = ++seq;
    const count = Math.min(limit + STEP, MAX);
    const res = await read(count);
    if (mine !== seq || gone()) return;
    limit = count;
    show(res);
  }

  async function load(): Promise<void> {
    const mine = ++seq;
    if (!names && (params.get("collection_id") || params.get("environment_id"))) void loadNames();
    try {
      const res = await read(limit);
      if (mine !== seq || ctx.signal.aborted) return;
      const unfiltered = !params.get("collection_id") && !params.get("environment_id");
      if (res.counts.all === 0 && unfiltered) {
        data = null;
        top.innerHTML = "";
        let runs = { total: 0, with_video: 0, tasks: 0 };
        try {
          runs = (await getSummary(ctx.projectId)).tasks.runs;
        } catch {
          runs = { total: 0, with_video: 0, tasks: 0 };
        }
        if (mine !== seq || gone()) return;
        body.innerHTML = emptyRunsHTML(runs);
        return;
      }
      show(res);
    } catch (err) {
      if (mine !== seq || ctx.signal.aborted) return;
      if (data && shownKey === viewKey()) {
        stale = true;
        paint();
      } else {
        paintTop();
        body.innerHTML = loadErrorHTML(err, "data-tp-retry-runs");
      }
    }
  }

  host.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-tp-retry-runs]")) {
        body.innerHTML = loadingHTML("rows");
        void load();
        return;
      }
      const chip = el.closest<HTMLElement>("[data-tp-where]");
      if (chip) {
        const w = chip.dataset.tpWhere as BatchWhere;
        ctx.go(
          { tab: "runs", params: { ...Object.fromEntries(params), where: w === "all" ? null : w } },
          { replace: true },
        );
        return;
      }
      if (el.closest("[data-tp-runs-unfilter]")) {
        ctx.go(
          { tab: "runs", params: { where: where === "all" ? null : where } },
          { replace: true },
        );
      }
    },
    { signal: ctx.signal },
  );

  void load();

  return {
    destroy: () => undefined,
    onRoute(r) {
      where = whereOf(r.params);
      params = new URLSearchParams(r.params);
      if (shownKey !== viewKey()) limit = STEP;
      void load();
    },
    refresh: () => void load(),
  };
}

export const tab: TabDef = { id: "runs", mount };

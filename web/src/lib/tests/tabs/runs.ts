// Corridas: the project's batches, newest first, filtered by where they ran. Rows are neither links
// nor expandable; the way into one run is the case page.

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
import { badgeHTML, type BadgeTone } from "../../ui/badge";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { panelHTML } from "../../ui/panel";
import { tableHTML, type TableColumn, type TableRow } from "../../ui/table";
import { tagHTML } from "../../ui/tag";
import { filterChipsHTML } from "../../ui/toolbar";
import { isLive, watchBatch } from "../batches";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { durationText, whenShort } from "../format";
import { metaInlineHTML } from "../steps-view";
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
    return { html: `<span class="tp-muted">${esc(t("tests.runs.deleted_collection"))}</span>` };
  return { html: `<b>${esc(b.collection_name)}</b>` };
}

// The task and the branch for a sandbox batch, the environment's name otherwise.
export function whereCell(b: Batch): string[] {
  if (b.environment_kind === "sandbox" && b.source_branch)
    return [b.task_key, t("tests.runs.branch", { branch: b.source_branch })].filter(Boolean);
  return [b.environment_label];
}

// created_by is the credential's signature: an email, "user:<id>", "key:<name>", "agent:<name>",
// or the dev token's bare "user". A person reads a name; a signature that names nobody reads
// "una persona".
export function byPerson(raw: string): string {
  const a = raw.trim();
  if (a.startsWith("agent:")) return a.slice("agent:".length) || t("tests.runs.by.someone");
  if (a.startsWith("key:")) return t("tests.runs.by.key", { name: a.slice("key:".length) });
  if (!a || a === DEV_MODE_AUTHOR || a.startsWith("user:")) return t("tests.runs.by.someone");
  return a;
}

// When a batch ran: its end, or its start while it runs. Resumen's squares and the case band use
// the same moment, so one batch reads one time everywhere.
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
    { label: t("tests.runs.col.collection"), width: "title" },
    { label: t("tests.runs.col.where") },
    { label: t("tests.runs.col.by") },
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
      { html: metaInlineHTML(whereCell(b)) },
      { html: `<span class="tp-muted">${esc(byCell(b))}</span>` },
      { html: resultHTML(b) },
      { html: `<span class="tp-nowrap">${esc(whenShort(batchAt(b), now))}</span>` },
      { html: `<span class="tp-nowrap">${esc(durationText(b.duration_ms))}</span>` },
    ],
  };
}

// The table sits in a bordered card, as in the prototype.
export function runsTableHTML(batches: Batch[], now?: Date): string {
  return panelHTML({
    tag: "div",
    flush: true,
    cls: "tp-runs-card",
    bodyHTML: tableHTML(
      runsColumns(),
      batches.map((b) => runRow(b, now)),
      { label: t("tests.runs.table_label"), empty: t("tests.runs.no_match") },
    ),
  });
}

// Names for the filter tag that do not depend on a batch row existing: the project's collections
// and environments.
export interface FilterNames {
  /** Absent when the list could not be read: then a missing id says nothing. */
  collections?: ReadonlyMap<string, string>;
  environments: ReadonlyMap<string, string>;
}

// The first name that is set; a deleted collection's empty name does not count.
function firstName(...names: Array<string | undefined>): string | undefined {
  return names.find((n) => n !== undefined && n !== "");
}

// The removable tag a Resumen row or a failing case leaves: "Smoke · Staging ✕". A collection
// that has not run has no batch row, so the names come from the lists first. One the list does
// not have, or whose batches lost their name, was deleted: the tag says so, as the rows do.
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
  const gone = (): boolean => ctx.signal.aborted;
  const watching = new Set<string>();

  host.innerHTML = `<div class="tp-runs"><div class="tp-runs-top" id="tp-runs-top"></div><div id="tp-runs-body"></div></div>`;
  const top = host.querySelector<HTMLElement>("#tp-runs-top") as HTMLElement;
  const body = host.querySelector<HTMLElement>("#tp-runs-body") as HTMLElement;
  body.innerHTML = loadingHTML("rows");

  function paint(): void {
    if (!data) return;
    top.innerHTML = filterTagHTML(params, data.batches, names) + chipsHTML(data.counts, where);
    body.innerHTML = (stale ? staleHTML() : "") + runsTableHTML(data.batches);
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

  // Collection and environment names for the filter tag; a failure leaves the generic words.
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

  async function load(): Promise<void> {
    const mine = ++seq;
    if (!names && (params.get("collection_id") || params.get("environment_id"))) void loadNames();
    try {
      // "none" is a filter of its own (batches without a project), never "every project".
      const res = await listBatches({
        project_id: ctx.projectId,
        where,
        collection_id: params.get("collection_id") ?? undefined,
        environment_id: params.get("environment_id") ?? undefined,
        limit: 50,
      });
      if (mine !== seq || ctx.signal.aborted) return;
      const unfiltered = !params.get("collection_id") && !params.get("environment_id");
      if (res.counts.all === 0 && unfiltered) {
        data = null;
        top.innerHTML = "";
        let runs = { total: 0, with_video: 0, tasks: 0 };
        try {
          runs = (await getSummary(ctx.projectId)).tasks.runs;
        } catch {
          // the empty state still reads without the task numbers
        }
        if (mine !== seq || gone()) return;
        body.innerHTML = emptyRunsHTML(runs);
        return;
      }
      data = res;
      stale = false;
      paint();
    } catch (err) {
      if (mine !== seq || ctx.signal.aborted) return;
      if (data) {
        stale = true;
        paint();
      } else body.innerHTML = loadErrorHTML(err, "data-tp-retry-runs");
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
      void load();
    },
    refresh: () => void load(),
  };
}

export const tab: TabDef = { id: "runs", mount };

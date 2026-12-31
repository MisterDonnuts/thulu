import { t } from "../../../i18n";
import {
  decideFlow,
  flowStepText,
  flowVersions,
  induceFlows,
  listFlows,
  type Flow,
  type FlowVersion,
} from "../../test-flows";
import { badgeHTML } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { disclosureHTML } from "../../ui/disclosure";
import { listRowHTML, listRowsHTML } from "../../ui/list-row";
import { logHTML } from "../../ui/log";
import { metaLineHTML } from "../../ui/meta";
import { noteHTML } from "../../ui/note";
import { panelHTML } from "../../ui/panel";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { routeURL } from "../router";
import { loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

export interface FlowsView {
  project: string;
  flows: Flow[];
  versions: Partial<Record<string, FlowVersion[]>>;
  canWrite: boolean;
  isPerson: boolean;
}

function whereText(f: Pick<Flow, "start_path">): string {
  return f.start_path
    ? t("tests.flows.starts_on", { path: f.start_path })
    : t("tests.flows.opens_its_page");
}

function stepsListHTML(f: Pick<Flow, "steps">): string {
  return listRowsHTML(
    f.steps.map((s, i) => ({
      size: "sm",
      flush: true,
      mono: true,
      wrap: "all",
      leadHTML: String(i + 1),
      title: flowStepText(s),
    })),
    { as: "ul" },
  );
}

function caseLinksHTML(project: string, f: Flow): string {
  if (!f.used_by.length) return esc(t("tests.flows.used_by_none"));
  const links = f.used_by
    .map(
      (c) =>
        `<a href="${esc(routeURL({ project, view: "case", caseRef: c.key }))}">${esc(c.key)}</a>`,
    )
    .join(", ");
  return `${esc(t("tests.flows.used_by", { count: f.used_by.length }))} ${links}`;
}

function versionsHTML(f: Flow, list: FlowVersion[] | undefined): string {
  if (!list) return "";
  return logHTML({
    key: `flow-versions:${f.id}`,
    label: t("tests.flows.versions_of", { name: f.name }),
    entries: list.map((v) => ({
      key: String(v.version),
      at: v.created_at,
      title: `v${v.version}`,
      meta: [v.created_by, whereText(v)].filter(Boolean).join(" · "),
      bodyHTML: stepsListHTML(v),
    })),
  });
}

export function proposedRowHTML(f: Flow, v: FlowsView): string {
  const actions = v.isPerson
    ? buttonHTML({
        label: t("tests.flows.approve"),
        size: "sm",
        variant: "primary",
        attrs: { "data-tp-flow-approve": f.id },
      }) +
      buttonHTML({
        label: t("tests.flows.discard"),
        size: "sm",
        variant: "ghost",
        attrs: { "data-tp-flow-discard": f.id },
      })
    : noteHTML({ text: t("tests.flows.person_decides"), tag: "span" });
  const params = f.params.length ? t("tests.flows.params", { params: f.params.join(", ") }) : "";
  return flowRowHTML(
    f,
    {
      meta: [t("tests.flows.seen_in", { count: f.seen_in }), whereText(f), params],
      actionsHTML: actions,
    },
    stepsListHTML(f),
  );
}

function flowRowHTML(
  f: Flow,
  o: { meta: string[]; asideHTML?: string; actionsHTML: string },
  moreHTML: string,
): string {
  const row = listRowHTML({
    title: f.name,
    mono: true,
    metaHTML: metaLineHTML(o.meta, { tag: "span" }),
    asideHTML: o.asideHTML,
    actionsHTML: o.actionsHTML,
  });
  return `<div data-tp-flow-row="${esc(f.id)}">${row}<div class="tp-flow-more">${moreHTML}</div></div>`;
}

export function activeRowHTML(f: Flow, v: FlowsView): string {
  const params = f.params.length ? t("tests.flows.params", { params: f.params.join(", ") }) : "";
  const shown = v.versions[f.id];
  const toggle =
    f.version > 1 && !shown
      ? buttonHTML({
          label: t("tests.flows.see_versions"),
          size: "sm",
          variant: "ghost",
          attrs: { "data-tp-flow-versions": f.id },
        })
      : "";
  return flowRowHTML(
    f,
    {
      meta: [t("tests.flows.version", { version: f.version }), whereText(f), params],
      asideHTML: badgeHTML(t("tests.flows.shared"), "ok", { shape: "pill" }),
      actionsHTML: toggle,
    },
    (f.description ? noteHTML({ text: f.description, tone: "neutral" }) : "") +
      noteHTML({ html: caseLinksHTML(v.project, f) }) +
      disclosureHTML({
        variant: "fields",
        summary: t("tests.flows.steps", { count: f.steps.length }),
        bodyHTML: stepsListHTML(f),
      }) +
      versionsHTML(f, shown),
  );
}

export function flowsHTML(v: FlowsView): string {
  const proposed = v.flows.filter((f) => f.state === "proposed");
  const active = v.flows.filter((f) => f.state === "active");
  const induce = v.canWrite
    ? buttonHTML({
        label: t("tests.flows.induce"),
        icon: "search",
        size: "sm",
        attrs: { "data-tp-flow-induce": "" },
      })
    : undefined;
  const review = proposed.length
    ? panelHTML({
        title: t("tests.flows.proposed_title"),
        aside: t("tests.flows.proposed_aside"),
        bodyHTML: `<div class="row-list">${proposed.map((f) => proposedRowHTML(f, v)).join("")}</div>`,
        flush: true,
        cls: "tp-panel",
      })
    : "";
  const shared = panelHTML({
    title: t("tests.flows.active_title"),
    aside: t("tests.flows.active_aside"),
    bodyHTML: active.length
      ? `<div class="row-list">${active.map((f) => activeRowHTML(f, v)).join("")}</div>`
      : emptyStateHTML({ size: "inline", body: t("tests.flows.none") }),
    flush: true,
    footHTML: induce,
    cls: "tp-panel",
  });
  return `<div class="tp-tabs-stack">${review}${shared}</div>`;
}

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  const project = ctx.projectId;
  let flows: Flow[] | null = null;
  const versions: Record<string, FlowVersion[]> = {};
  let stale = false;
  let seq = 0;

  const view = (): FlowsView => ({
    project,
    flows: flows ?? [],
    versions,
    canWrite: ctx.canWrite,
    isPerson: ctx.isPerson,
  });

  function paint(): void {
    if (!flows) return;
    host.innerHTML = (stale ? staleHTML() : "") + flowsHTML(view());
    ctx.setTabCount("flows", flows.filter((f) => f.state === "proposed").length || null);
  }

  async function load(): Promise<void> {
    const mine = ++seq;
    try {
      const got = project === "none" ? [] : await listFlows(project);
      if (mine !== seq || ctx.signal.aborted) return;
      flows = got;
      stale = false;
      paint();
    } catch (err) {
      if (mine !== seq || ctx.signal.aborted) return;
      if (flows) {
        stale = true;
        paint();
      } else host.innerHTML = loadErrorHTML(err, "data-tp-retry-flows");
    }
  }

  async function act(run: () => Promise<unknown>, done: string): Promise<void> {
    try {
      await run();
      ctx.toast(done, "ok");
    } catch (err) {
      ctx.toast(err instanceof Error ? err.message : String(err), "err");
    }
    await load();
  }

  host.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-tp-retry-flows]")) {
        host.innerHTML = loadingHTML("rows");
        void load();
        return;
      }
      if (el.closest("[data-tp-flow-induce]")) {
        void act(async () => {
          const found = await induceFlows(project);
          ctx.toast(t("tests.flows.induced", { count: found.length }), "info");
        }, t("tests.flows.induce_done"));
        return;
      }
      const approve = el.closest<HTMLElement>("[data-tp-flow-approve]");
      if (approve) {
        void act(
          () => decideFlow(approve.dataset.tpFlowApprove ?? "", true),
          t("tests.flows.approved"),
        );
        return;
      }
      const discard = el.closest<HTMLElement>("[data-tp-flow-discard]");
      if (discard) {
        void act(
          () => decideFlow(discard.dataset.tpFlowDiscard ?? "", false),
          t("tests.flows.discarded"),
        );
        return;
      }
      const more = el.closest<HTMLElement>("[data-tp-flow-versions]");
      if (more) {
        const id = more.dataset.tpFlowVersions ?? "";
        void flowVersions(id).then(
          (list) => {
            versions[id] = list;
            paint();
          },
          (err: unknown) => ctx.toast(err instanceof Error ? err.message : String(err), "err"),
        );
      }
    },
    { signal: ctx.signal },
  );

  host.innerHTML = loadingHTML("rows");
  void load();
  return { destroy: () => undefined, refresh: () => void load() };
}

export const tab: TabDef = { id: "flows", mount };

import { t } from "../../../i18n";
import {
  getCoverage,
  getMap,
  getRoute,
  getScreen,
  type Here,
  type MapContext,
  type MapCoverage,
  type MapMove,
  type MapOverview,
  type RouteStep,
  type ScreenDetail,
} from "../../test-map";
import { badgeHTML } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { fieldHTML } from "../../ui/form";
import { inputHTML } from "../../ui/control";
import { listRowsHTML } from "../../ui/list-row";
import { metaLineHTML } from "../../ui/meta";
import { noteHTML } from "../../ui/note";
import { panelHTML, sectionHeadHTML } from "../../ui/panel";
import { tableHTML, type TableColumn, type TableRow } from "../../ui/table";
import { filterChipsHTML } from "../../ui/toolbar";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { whenShort } from "../format";
import { routeURL } from "../router";
import { loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

export interface MapView {
  project: string;
  context: MapContext;
  map: MapOverview;
  coverage: MapCoverage | null;
  screen: ScreenDetail | null;
  route: { from: string; to: string; steps: RouteStep[] | null } | null;
}

export function hereBadgeHTML(here: Here | undefined): string {
  if (here === "verified") return badgeHTML(t("tests.map.verified_here"), "ok", { shape: "pill" });
  if (here === "not_verified")
    return badgeHTML(t("tests.map.not_verified_here"), "warn", { shape: "pill" });
  return "";
}

export function contextHTML(v: MapView): string {
  if (!v.map.places.length) return "";
  const envs = filterChipsHTML(
    [
      { value: "", label: t("tests.map.everywhere") },
      ...v.map.places.map((p) => ({
        value: p.environment_id,
        label: p.environment || p.environment_id,
      })),
    ],
    v.context.environment ?? "",
    { size: "md", attr: "tp-map-env", label: t("tests.map.environment") },
  );
  const place = v.map.places.find((p) => p.environment_id === v.context.environment);
  const accounts = place?.accounts.length
    ? filterChipsHTML(
        [
          { value: "", label: t("tests.map.any_account") },
          ...place.accounts.map((a) => ({ value: a, label: a })),
        ],
        v.context.account ?? "",
        { size: "sm", attr: "tp-map-account", label: t("tests.map.account") },
      )
    : "";
  return `<div class="tp-map-context">${envs}${accounts}</div>`;
}

export function coverageHTML(c: MapCoverage | null, inContext: boolean): string {
  if (!c) return "";
  const parts = [
    t("tests.map.screens", { count: c.screens }),
    inContext ? t("tests.map.cov_not_here", { count: c.not_verified_here.length }) : "",
    t("tests.map.cov_stale", { count: c.stale.length }),
    t("tests.map.cov_one_case", { count: c.one_case.length }),
  ];
  return metaLineHTML(parts, { cls: "tp-map-coverage" });
}

const screenLink = (path: string) =>
  buttonHTML({ label: path, variant: "link", cls: "mono", attrs: { "data-tp-map-screen": path } });

export function screensTableHTML(v: MapView): string {
  const cols: TableColumn[] = [
    { label: t("tests.map.col_page") },
    { label: t("tests.map.col_variants"), num: true },
    { label: t("tests.map.col_cases"), num: true },
    { label: t("tests.map.col_seen_in") },
    { label: t("tests.map.col_last") },
    { label: t("tests.map.col_here"), hideLabel: true },
  ];
  const rows: TableRow[] = v.map.screens.map((s) => ({
    current: v.screen?.path === s.path,
    cells: [
      { html: screenLink(s.path), sub: s.title },
      s.variants,
      s.cases,
      s.environments.join(", "),
      whenShort(s.last_seen),
      { html: hereBadgeHTML(s.here) },
    ],
  }));
  return tableHTML(cols, rows, { label: t("tests.map.screens_label"), empty: t("tests.map.none") });
}

function movesHTML(title: string, moves: MapMove[]): string {
  if (!moves.length) return "";
  return mapSectionHTML(
    title,
    listRowsHTML(
      moves.map((m) => ({
        size: "sm",
        flush: true,
        wrap: "all",
        titleHTML: `<span class="mono">${esc(m.action)}</span> → ${screenLink(m.path)}`,
        aside: `×${m.times}`,
      })),
      { as: "ul" },
    ),
  );
}

function mapSectionHTML(title: string, bodyHTML: string): string {
  return `<section>${sectionHeadHTML({ title, level: 4 })}${bodyHTML}</section>`;
}

export function screenHTML(v: MapView): string {
  const d = v.screen;
  if (!d) return "";
  const cases = d.cases.length
    ? d.cases
        .map(
          (c) =>
            `<a href="${esc(routeURL({ project: v.project, view: "case", caseRef: c.key }))}">${esc(c.key)}</a>`,
        )
        .join(", ")
    : esc(t("tests.map.no_cases"));
  const flows = d.flows.length
    ? mapSectionHTML(
        t("tests.map.flows_here"),
        noteHTML({ text: d.flows.map((f) => f.name).join(", "), mono: true, tone: "neutral" }),
      )
    : "";
  const sightings = tableHTML(
    [
      { label: t("tests.map.col_env") },
      { label: t("tests.map.col_account") },
      { label: t("tests.map.col_version"), mono: true },
      { label: t("tests.map.col_case") },
      { label: t("tests.map.col_when") },
    ],
    d.sightings.map((g) => ({
      cells: [
        g.environment,
        g.account || t("tests.map.no_login"),
        g.version,
        g.case_key,
        whenShort(g.seen_at),
      ],
    })),
    { label: t("tests.map.sightings") },
  );
  return panelHTML({
    title: d.path,
    statusHTML: hereBadgeHTML(d.here) || undefined,
    aside: [d.title, t("tests.map.variants", { count: d.variants.length })]
      .filter(Boolean)
      .join(" · "),
    bodyHTML:
      noteHTML({ html: `${esc(t("tests.map.cases_here"))} ${cases}` }) +
      movesHTML(t("tests.map.moves_out"), d.out) +
      movesHTML(t("tests.map.moves_in"), d.in) +
      flows +
      mapSectionHTML(t("tests.map.sightings"), sightings),
    pad: "md",
    bodyCls: "panel-stack",
    cls: "tp-panel",
  });
}

export function routeHTML(v: MapView): string {
  const r = v.route;
  const form =
    `<form class="tp-map-route" data-tp-map-route>` +
    fieldHTML({
      label: t("tests.map.route_from"),
      for: "tp-map-from",
      control: inputHTML({
        mono: true,
        attrs: { id: "tp-map-from", name: "from", value: r?.from, autocomplete: "off" },
      }),
    }) +
    fieldHTML({
      label: t("tests.map.route_to"),
      for: "tp-map-to",
      control: inputHTML({
        mono: true,
        attrs: { id: "tp-map-to", name: "to", value: r?.to, autocomplete: "off" },
      }),
    }) +
    buttonHTML({ label: t("tests.map.route_find"), size: "sm", type: "submit" }) +
    `</form>`;
  let result = "";
  if (r?.steps === null) result = noteHTML({ text: t("tests.map.route_none") });
  else if (r?.steps) {
    result = listRowsHTML(
      r.steps.map((s, i) => ({
        size: "sm",
        flush: true,
        wrap: "all",
        leadHTML: String(i + 1),
        titleHTML: `${screenLink(s.from)} · <span class="mono">${esc(s.action)}</span> → ${screenLink(s.to)}`,
      })),
      { as: "ul" },
    );
  }
  return panelHTML({
    title: t("tests.map.route_title"),
    aside: t("tests.map.route_aside"),
    bodyHTML: form + result,
    pad: "md",
    bodyCls: "panel-stack",
    cls: "tp-panel",
  });
}

export function mapHTML(v: MapView): string {
  if (!v.map.screens.length) {
    return panelHTML({
      title: t("tests.map.title"),
      bodyHTML: emptyStateHTML({ size: "inline", body: t("tests.map.none") }),
      cls: "tp-panel",
    });
  }
  const main = panelHTML({
    title: t("tests.map.title"),
    aside: t("tests.map.aside"),
    bodyHTML:
      contextHTML(v) +
      coverageHTML(v.coverage, Boolean(v.context.environment)) +
      screensTableHTML(v),
    flush: true,
    cls: "tp-panel",
  });
  return `<div class="tp-tabs-stack">${main}${screenHTML(v)}${routeHTML(v)}</div>`;
}

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  const project = ctx.projectId;
  const ctxOf = (p: URLSearchParams): MapContext => ({
    environment: p.get("environment") ?? undefined,
    account: p.get("account") ?? undefined,
  });
  let context = ctxOf(ctx.route.params);
  let selected = ctx.route.params.get("screen") ?? "";
  let map: MapOverview | null = null;
  let coverage: MapCoverage | null = null;
  let screen: ScreenDetail | null = null;
  let route: MapView["route"] = null;
  let stale = false;
  let seq = 0;

  const paint = (): void => {
    if (!map) return;
    host.innerHTML =
      (stale ? staleHTML() : "") + mapHTML({ project, context, map, coverage, screen, route });
  };

  async function load(): Promise<void> {
    const mine = ++seq;
    if (project === "none") {
      map = { screens: [], places: [] };
      paint();
      return;
    }
    try {
      const [m, c, d] = await Promise.all([
        getMap(project, context),
        getCoverage(project, context),
        selected ? getScreen(project, selected, context).catch(() => null) : Promise.resolve(null),
      ]);
      if (mine !== seq || ctx.signal.aborted) return;
      [map, coverage, screen, stale] = [m, c, d, false];
      paint();
    } catch (err) {
      if (mine !== seq || ctx.signal.aborted) return;
      if (map) {
        stale = true;
        paint();
      } else host.innerHTML = loadErrorHTML(err, "data-tp-retry-map");
    }
  }

  const go = (params: Record<string, string>) =>
    ctx.go(
      {
        tab: "map",
        params: {
          environment: context.environment ?? "",
          account: context.account ?? "",
          screen: selected,
          ...params,
        },
      },
      { replace: true },
    );

  host.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-tp-retry-map]")) {
        host.innerHTML = loadingHTML("rows");
        void load();
        return;
      }
      const env = el.closest<HTMLElement>("[data-tp-map-env]");
      if (env) {
        go({ environment: env.dataset.tpMapEnv ?? "", account: "" });
        return;
      }
      const account = el.closest<HTMLElement>("[data-tp-map-account]");
      if (account) {
        go({ account: account.dataset.tpMapAccount ?? "" });
        return;
      }
      const pick = el.closest<HTMLElement>("[data-tp-map-screen]");
      if (pick) go({ screen: pick.dataset.tpMapScreen ?? "" });
    },
    { signal: ctx.signal },
  );
  host.addEventListener(
    "submit",
    (e) => {
      const form = (e.target as HTMLElement).closest<HTMLFormElement>("[data-tp-map-route]");
      if (!form) return;
      e.preventDefault();
      const data = new FormData(form);
      const from = String(data.get("from") ?? "").trim();
      const to = String(data.get("to") ?? "").trim();
      if (!from || !to) return;
      void getRoute(project, from, to).then(
        (r) => {
          route = { from, to, steps: r.found ? (r.steps ?? []) : null };
          paint();
        },
        (err: unknown) => ctx.toast(err instanceof Error ? err.message : String(err), "err"),
      );
    },
    { signal: ctx.signal },
  );

  host.innerHTML = loadingHTML("rows");
  void load();
  return {
    destroy: () => undefined,
    onRoute(r) {
      context = ctxOf(r.params);
      selected = r.params.get("screen") ?? "";
      void load();
    },
    refresh: () => void load(),
  };
}

export const tab: TabDef = { id: "map", mount };

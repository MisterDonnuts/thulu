import { t } from "../i18n";
import { metricLabel, type CustomMetric } from "./env-cards";
import { buttonHTML, esc, fieldHTML, inputHTML, panelHTML, selectHTML } from "./ui";

export interface ChartType {
  type: string;
  title: string;
  description: string;
  min_series: number;
  max_series: number;
  group_by: "forbidden" | "optional" | "required";
  kinds?: string[];
  time_axis: boolean;
}

export interface ChartCatalog {
  charts: ChartType[];
  aggs_by_kind: Record<string, string[]>;
}

export interface PanelSpec {
  id?: string;
  type: string;
  title: string;
  group_by?: string;
  range_hours?: number;
  width?: number;
  series: Array<{ metric: string; service: string; agg: string; label?: string }>;
}

export function blankPanel(metrics: CustomMetric[]): PanelSpec | null {
  const m = metrics.at(0);
  if (!m) return null;
  return {
    type: "line",
    title: metricLabel(m),
    range_hours: 24,
    width: 1,
    series: [{ metric: m.name, service: m.service, agg: m.kind === "counter" ? "sum" : "last" }],
  };
}

export function chartFits(c: ChartType, m: CustomMetric | undefined): boolean {
  if (!m) return true;
  if (c.kinds?.length && !c.kinds.includes(m.kind)) return false;
  if (c.group_by === "required" && !m.labels.length) return false;
  return true;
}

function field(label: string, id: string, control: string, grow = false): string {
  return fieldHTML({ label, for: id, control, size: "sm", grow });
}

export function panelRowHTML(
  p: PanelSpec,
  i: number,
  metrics: CustomMetric[],
  catalog: ChartCatalog,
): string {
  const spec = catalog.charts.find((c) => c.type === p.type);
  const first = p.series.at(0);
  const metric = metrics.find((m) => m.name === first?.metric && m.service === first.service);
  const multi = p.series.length > 1;

  const at = (name: string) => ({ "data-dp": i, "data-dp-field": name });
  const typeOpts = catalog.charts
    .filter((c) => c.type === p.type || chartFits(c, metric))
    .map((c) => ({ value: c.type, label: c.title, title: c.description }));
  const metricOpts = metrics.map((m, mi) => ({
    value: String(mi),
    label: `${m.service} · ${metricLabel(m)} (${m.kind})`,
  }));
  const aggOpts = (catalog.aggs_by_kind[metric?.kind ?? "counter"] ?? []).map((a) => ({
    value: a,
    label: a,
  }));
  const groupOpts = [
    { value: "", label: t("lib.dash_panels.options.no_group") },
    ...(metric?.labels ?? []).map((l) => ({ value: l, label: l })),
  ];

  const head =
    field(
      t("lib.dash_panels.fields.title"),
      `dp-${i}-title`,
      inputHTML({
        attrs: {
          id: `dp-${i}-title`,
          value: p.title,
          placeholder: t("lib.dash_panels.labels.title_placeholder"),
          ...at("title"),
        },
      }),
      true,
    ) +
    field(
      t("lib.dash_panels.fields.type"),
      `dp-${i}-type`,
      selectHTML({
        options: typeOpts,
        value: p.type,
        attrs: { id: `dp-${i}-type`, ...at("type") },
      }),
    ) +
    buttonHTML({
      iconOnly: true,
      icon: "trash",
      variant: "danger",
      size: "sm",
      label: t("lib.dash_panels.buttons.remove"),
      attrs: { "data-dp-del": i },
    });
  const what = multi
    ? `<span class="muted">${esc(t("lib.dash_panels.labels.multi_series", { count: p.series.length }))}</span>`
    : field(
        t("lib.dash_panels.fields.metric"),
        `dp-${i}-metric`,
        selectHTML({
          options: metricOpts,
          value: metric ? String(metrics.indexOf(metric)) : undefined,
          attrs: { id: `dp-${i}-metric`, ...at("metric") },
        }),
        true,
      ) +
      field(
        t("lib.dash_panels.fields.agg"),
        `dp-${i}-agg`,
        selectHTML({
          options: aggOpts,
          value: first?.agg,
          attrs: { id: `dp-${i}-agg`, ...at("agg") },
        }),
      );
  const how =
    field(
      t("lib.dash_panels.fields.group_by"),
      `dp-${i}-group_by`,
      selectHTML({
        options: groupOpts,
        value: p.group_by ?? "",
        attrs: {
          id: `dp-${i}-group_by`,
          ...at("group_by"),
          disabled: spec?.group_by === "forbidden",
          title:
            spec?.group_by === "required"
              ? t("lib.dash_panels.hints.group_required")
              : t("lib.dash_panels.hints.group_optional"),
        },
      }),
    ) +
    field(
      t("lib.dash_panels.fields.range"),
      `dp-${i}-range`,
      inputHTML({
        type: "number",
        attrs: {
          id: `dp-${i}-range`,
          min: 1,
          max: 2160,
          value: p.range_hours ?? 24,
          ...at("range_hours"),
        },
      }),
    ) +
    field(
      t("lib.dash_panels.fields.width"),
      `dp-${i}-width`,
      selectHTML({
        options: [
          { value: "1", label: t("lib.dash_panels.options.half_row") },
          { value: "2", label: t("lib.dash_panels.options.full_row") },
        ],
        value: String(p.width ?? 1),
        attrs: { id: `dp-${i}-width`, ...at("width") },
      }),
    );
  return panelHTML({
    size: "sm",
    tag: "div",
    bodyHTML:
      `<div class="form-stack">` +
      `<div class="form-row">${head}</div>` +
      `<div class="form-row">${what}${how}</div>` +
      `</div>`,
  });
}

export function applyPanelEdit(
  p: PanelSpec,
  field: string,
  value: string,
  metrics: CustomMetric[],
  catalog: ChartCatalog,
): boolean {
  switch (field) {
    case "title":
      p.title = value;
      return false;
    case "type": {
      p.type = value;
      const spec = catalog.charts.find((c) => c.type === value);
      if (spec?.group_by === "forbidden") p.group_by = "";
      if (spec?.group_by === "required" && !p.group_by) {
        const first = p.series.at(0);
        const m = metrics.find((x) => x.name === first?.metric && x.service === first.service);
        p.group_by = m?.labels[0] ?? "";
      }
      return true;
    }
    case "metric": {
      const m = metrics.at(Number(value));
      if (!m) return false;
      p.series[0] = {
        metric: m.name,
        service: m.service,
        agg: (catalog.aggs_by_kind[m.kind] ?? ["sum"])[0],
      };
      if (p.group_by && !m.labels.includes(p.group_by)) p.group_by = "";
      const current = catalog.charts.find((c) => c.type === p.type);
      if (current && !chartFits(current, m)) {
        const next = catalog.charts.find((c) => chartFits(c, m));
        if (next) applyPanelEdit(p, "type", next.type, metrics, catalog);
      }
      return true;
    }
    case "agg":
      if (p.series[0]) p.series[0].agg = value;
      return false;
    case "group_by":
      p.group_by = value;
      return false;
    case "range_hours":
      p.range_hours = Number(value) || 24;
      return false;
    case "width":
      p.width = Number(value) || 1;
      return false;
  }
  return false;
}

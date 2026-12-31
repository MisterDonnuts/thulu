import { t } from "../../../i18n";
import {
  createFeature,
  deleteFeature,
  getLibrary,
  runCases,
  updateFeature,
  type EnvRef,
  type LibraryCaseRow,
  type LibraryFeature,
  type LibraryFilter,
  type LibraryResponse,
  type Outcome,
} from "../../tests-api";
import { actionBarHTML } from "../../ui/action-bar";
import { badgeHTML } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { confirmDialog } from "../../ui/confirm";
import { checkHTML } from "../../ui/check";
import { inputHTML } from "../../ui/control";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { fieldHTML } from "../../ui/form";
import { listRowHTML, rowGroupBoxedHTML, rowCheckHTML } from "../../ui/list-row";
import { bindMenu, menuHTML, type MenuEntry } from "../../ui/menu";
import { noteHTML } from "../../ui/note";
import { pageHeadHTML } from "../../ui/page-head";
import { meterHTML } from "../../ui/progress";
import { tagHTML, type TagBucket } from "../../ui/tag";
import { filterChipsHTML, searchHTML, setChipsPressed } from "../../ui/toolbar";
import { openCollectionsMenu } from "../collections-menu";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { whenShort } from "../format";
import { outcomeIconHTML, outcomePast, squareOf } from "../outcome";
import { routeURL } from "../router";
import { applyIndeterminate, Selection } from "../selection";
import { squareStripHTML } from "../squares";
import { errorText, loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

const NO_FEATURE = "";
const SEARCH_MS = 200;

export function filterOf(p: URLSearchParams): LibraryFilter {
  const f = p.get("filter");
  return f === "failing" || f === "archived" ? f : "all";
}

const ENV_STATE: Record<Outcome | "none" | "off", () => string> = {
  pass: () => t("tests.library.env_state.pass"),
  fail: () => t("tests.library.env_state.fail"),
  blocked: () => t("tests.library.env_state.blocked"),
  flaky: () => t("tests.library.env_state.flaky"),
  not_run: () => t("tests.library.env_state.not_run"),
  none: () => t("tests.library.env_state.none"),
  off: () => t("tests.library.env_state.off"),
};

const ENV_DOT: Partial<Record<Outcome, TagBucket>> = {
  pass: "green",
  fail: "red",
  blocked: "orange",
  flaky: "orange",
};

export interface LibraryView {
  projectId: string;
  data: LibraryResponse;
  filter: LibraryFilter;
  q: string;
  sel: Selection;
  canWrite: boolean;
  isPerson: boolean;
  renaming: string;
  now?: Date;
}

export function envShort(env: EnvRef, all: EnvRef[]): string {
  if (env.is_production && all.filter((e) => e.is_production).length === 1)
    return t("tests.common.env.prod_short");
  return env.label;
}

export function envMarkHTML(m: LibraryCaseRow["envs"][number], envs: EnvRef[]): string {
  const env = envs.find((e) => e.id === m.environment_id);
  if (!env) return "";
  const label = envShort(env, envs);
  if (!m.runs_here) {
    return tagHTML(label, {
      size: "sm",
      dashed: true,
      title: t("tests.library.env_mark", { env: env.label, state: ENV_STATE.off() }),
    });
  }
  const state = m.outcome ? ENV_STATE[m.outcome]() : ENV_STATE.none();
  return tagHTML(label, {
    size: "sm",
    dot: m.outcome ? ENV_DOT[m.outcome] : undefined,
    title: t("tests.library.env_mark", { env: env.label, state }),
  });
}

export function caseRowHTML(c: LibraryCaseRow, v: LibraryView): string {
  const on = v.sel.has(c.id);
  const primary = v.data.primary_environment;
  const strip = c.history.length
    ? squareStripHTML(
        c.history.map((h) => ({
          kind: squareOf(h.outcome),
          tip: t("tests.library.run_tip", {
            when: whenShort(h.at, v.now),
            result: outcomePast(h.outcome),
          }),
        })),
        {
          mini: true,
          label: t("tests.library.history_label", { env: primary?.label ?? "" }),
        },
      )
    : "<span></span>";
  const noTake = c.has_take
    ? ""
    : tagHTML(t("tests.library.no_take"), { size: "sm", tone: "muted", inline: true });
  const box = checkHTML({
    label: t("tests.library.pick", { key: c.key }),
    hideLabel: true,
    checked: on,
    inputAttrs: { "data-tp-pick": c.id },
  });
  const row = listRowHTML({
    href: routeURL({ project: v.projectId, view: "case", caseRef: c.key }),
    cls: "tp-lra",
    cells: true,
    leadHTML:
      outcomeIconHTML(c.has_take ? c.outcome : null) +
      noteHTML({ text: c.key, tag: "span", mono: true }),
    title: c.title,
    badgesHTML: noTake,
    wrap: true,
    asideHTML: `${strip}<span class="tp-ems">${c.envs.map((m) => envMarkHTML(m, v.data.environments)).join("")}</span>`,
  });
  return rowCheckHTML(box, row, { cls: "tp-lr", attrs: { "data-tp-row": c.id } });
}

function groupBoxHTML(ids: string[], name: string, v: LibraryView): string {
  if (!ids.length) return "";
  const st = v.sel.groupState(ids);
  return checkHTML({
    label: t("tests.library.pick_group", { name }),
    hideLabel: true,
    checked: st === "all",
    inputAttrs: {
      "data-tp-group": ids.join(","),
      "data-tp-ind": st === "some" ? "" : undefined,
    },
  });
}

function featureMoreHTML(f: LibraryFeature, v: LibraryView): string {
  if (!v.canWrite) return "";
  return buttonHTML({
    label: t("tests.library.feature.more", { name: f.name }),
    icon: "more",
    iconOnly: true,
    variant: "ghost",
    size: "sm",
    attrs: { "data-tp-feat-more": f.id },
  });
}

export function featureMenuEntries(f: LibraryFeature, v: LibraryView): MenuEntry[] {
  const person = v.isPerson;
  const reason = person ? undefined : t("tests.common.person_only");
  return [
    {
      title: t("tests.library.feature.rename"),
      icon: "edit",
      attrs: { "data-tp-feat-act": "rename" },
    },
    {
      title: f.critical
        ? t("tests.library.feature.uncritical")
        : t("tests.library.feature.critical"),
      icon: "flag",
      disabled: !person || undefined,
      sub: reason,
      attrs: { "data-tp-feat-act": f.critical ? "uncritical" : "critical" },
    },
    { sep: true },
    {
      title: t("tests.library.feature.delete"),
      icon: "trash",
      danger: true,
      attrs: { "data-tp-feat-act": "delete" },
    },
  ];
}

function featureHeadHTML(f: LibraryFeature, ids: string[], v: LibraryView): string {
  const crit = f.critical
    ? tagHTML(t("tests.library.critical"), { tone: "danger", inline: true, size: "sm" })
    : "";
  const proposed =
    f.status === "proposed"
      ? badgeHTML(t("tests.library.feature.proposed"), "accent", { shape: "pill", size: "sm" }) +
        (v.isPerson && v.canWrite
          ? buttonHTML({
              label: t("tests.library.feature.approve"),
              variant: "link",
              attrs: { "data-tp-feat-approve": f.id },
            })
          : "")
      : "";
  const status = crit + passingHTML(f.passing, f.total) + proposed;
  const head =
    v.renaming === f.id
      ? `<div class="tp-lgh-edit">${inputHTML({
          look: "title",
          attrs: {
            value: f.name,
            "data-tp-rename": f.id,
            "aria-label": t("tests.library.feature.rename_label"),
            maxlength: 80,
          },
        })}${status}</div>`
      : pageHeadHTML({
          level: "section",
          flush: true,
          line: true,
          title: f.name,
          statusHTML: status,
          actionsHTML: featureMoreHTML(f, v),
        });
  return `<div class="tp-lgh">${groupBoxHTML(ids, f.name, v)}${head}</div>`;
}

function passingHTML(passed: number, total: number): string {
  if (!total) return noteHTML({ text: t("tests.library.no_cases"), tag: "span" });
  const label = t("tests.library.passing", { passed, total });
  return (
    meterHTML((passed / total) * 100, {
      size: "sm",
      inline: true,
      tone: "ok",
      label,
      cls: "tp-lg-meter",
    }) + noteHTML({ text: label, tag: "span" })
  );
}

function rowsHTML(rows: LibraryCaseRow[], v: LibraryView): string {
  return rowGroupBoxedHTML(rows.map((c) => caseRowHTML(c, v)).join(""), {
    cls: "row-list tp-lrs",
  });
}

export function deleteMessage(count: number): string {
  return count
    ? t("tests.library.feature.delete_message", { count })
    : t("tests.library.feature.delete_message_none");
}

function newCaseForFeatureHTML(f: LibraryFeature, v: LibraryView): string {
  return emptyStateHTML({
    size: "inline",
    dashed: true,
    body: t("tests.library.feature_empty", { name: f.name }),
    action: {
      label: t("tests.library.new_case"),
      size: "sm",
      href: routeURL({ project: v.projectId, view: "new", params: { feature: f.id } }),
      disabled: !v.canWrite,
      title: v.canWrite ? undefined : t("tests.common.viewer"),
    },
  });
}

export function groupHTML(f: LibraryFeature, v: LibraryView): string {
  const ids = f.cases.map((c) => c.id);
  const filtered = v.filter !== "all" || v.q.trim() !== "";
  if (!f.cases.length && filtered) return "";
  const body = f.cases.length ? rowsHTML(f.cases, v) : newCaseForFeatureHTML(f, v);
  return `<section class="tp-lg" data-tp-feature="${esc(f.id)}">${featureHeadHTML(f, ids, v)}${body}</section>`;
}

function noFeatureHTML(v: LibraryView): string {
  const rows = v.data.no_feature;
  if (!rows.length) return "";
  const name = t("tests.library.no_feature");
  const passing = rows.filter((c) => c.outcome === "pass").length;
  const ids = rows.map((c) => c.id);
  const head = pageHeadHTML({
    level: "section",
    flush: true,
    line: true,
    title: name,
    statusHTML: passingHTML(passing, rows.length),
  });
  return (
    `<section class="tp-lg" data-tp-feature="${NO_FEATURE}">` +
    `<div class="tp-lgh">${groupBoxHTML(ids, name, v)}${head}</div>${rowsHTML(rows, v)}</section>`
  );
}

export function listHTML(v: LibraryView): string {
  const groups = v.data.features.map((f) => groupHTML(f, v)).join("") + noFeatureHTML(v);
  if (!groups) return emptyStateHTML({ size: "inline", body: t("tests.library.no_match") });
  return groups;
}

export function isLibraryEmpty(d: LibraryResponse, filter: LibraryFilter, q: string): boolean {
  return d.counts.all === 0 && d.counts.archived === 0 && filter === "all" && !q.trim();
}

export function emptyLibraryHTML(projectId: string, pending: number, canWrite: boolean): string {
  const review =
    pending > 0
      ? buttonHTML({
          label: t("tests.library.empty.review", { count: pending }),
          variant: "primary",
          href: routeURL({ project: projectId, tab: "review" }),
        })
      : "";
  const add = buttonHTML({
    label: t("tests.library.new_case"),
    variant: pending > 0 ? "default" : "primary",
    href: routeURL({ project: projectId, view: "new" }),
    disabled: !canWrite,
    title: canWrite ? undefined : t("tests.common.viewer"),
  });
  return emptyStateHTML({
    size: "block",
    icon: "tt-checklist",
    title: t("tests.library.empty.title"),
    body: t("tests.library.empty.body"),
    actionHTML: review + add,
  });
}

export function chipsHTML(d: LibraryResponse, filter: LibraryFilter): string {
  const items = [
    { value: "all", label: t("tests.library.filter.all"), count: d.counts.all },
    { value: "failing", label: t("tests.library.filter.failing"), count: d.counts.failing },
  ];
  if (d.counts.archived > 0)
    items.push({
      value: "archived",
      label: t("tests.library.filter.archived"),
      count: d.counts.archived,
    });
  return filterChipsHTML(items, filter, {
    size: "md",
    attr: "tp-filter",
    label: t("tests.library.filter.label"),
  });
}

export function toolbarHTML(v: Pick<LibraryView, "projectId" | "q" | "canWrite">): string {
  const viewer = v.canWrite ? undefined : t("tests.common.viewer");
  const newFeature =
    v.projectId === "none"
      ? ""
      : buttonHTML({
          label: t("tests.library.feature.new"),
          icon: "plus",
          disabled: !v.canWrite,
          title: viewer,
          attrs: { "data-tp-feat-new": "" },
        });
  return (
    `<div class="tp-ltool">` +
    searchHTML({
      id: "tp-lib-q",
      placeholder: t("tests.library.search"),
      label: t("tests.library.search_label"),
      value: v.q,
      width: 300,
      cls: "tp-ltool-q",
      attrs: { "data-tp-search": "" },
    }) +
    `<span class="tp-ltool-chips" id="tp-lib-chips"></span>` +
    newFeature +
    buttonHTML({
      label: t("tests.library.new_case"),
      icon: "plus",
      variant: "primary",
      cls: "tp-ltool-new",
      href: routeURL({ project: v.projectId, view: "new" }),
      disabled: !v.canWrite,
      title: viewer,
    }) +
    `</div>`
  );
}

export function selectionBarHTML(n: number, canRun: boolean, runTitle?: string): string {
  if (!n) return "";
  const actions =
    buttonHTML({
      label: t("tests.common.cols_menu.label"),
      variant: "primary",
      attrs: { "data-tp-bar-cols": "", "aria-haspopup": "menu" },
    }) +
    buttonHTML({
      label: t("tests.common.run_now"),
      disabled: !canRun,
      title: runTitle,
      attrs: { "data-tp-bar-run": "" },
    }) +
    buttonHTML({ label: t("tests.common.cancel"), attrs: { "data-tp-bar-clear": "" } });
  return actionBarHTML({
    label: t("tests.common.selected", { count: n }),
    regionLabel: t("tests.common.selected_region"),
    actionsHTML: actions,
    sticky: true,
    cls: "tp-selbar",
  });
}

export function barLift(bar: { top: number; bottom: number }, viewportHeight: number): number {
  if (bar.bottom <= 0 || bar.top >= viewportHeight) return 0;
  return Math.max(0, Math.round(viewportHeight - bar.top));
}

function allRows(d: LibraryResponse): LibraryCaseRow[] {
  return [...d.features.flatMap((f) => f.cases), ...d.no_feature];
}

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  let filter = filterOf(ctx.route.params);
  let q = ctx.route.params.get("q") ?? "";
  let data: LibraryResponse | null = null;
  let stale = false;
  let seq = 0;
  let renaming = "";
  let typing = 0;
  const keys = new Map<string, string>();
  const sel = new Selection(() => paintSelection());

  host.innerHTML = `<div class="tp-library"><div id="tp-lib-top"></div><div id="tp-lib-stale"></div><div id="tp-lib-list"></div><div id="tp-lib-bar"></div></div>`;
  const part = (id: string): HTMLElement =>
    host.querySelector<HTMLElement>(`#${id}`) as HTMLElement;
  const top = part("tp-lib-top");
  const staleBox = part("tp-lib-stale");
  const list = part("tp-lib-list");
  const bar = part("tp-lib-bar");

  const view = (d: LibraryResponse): LibraryView => ({
    projectId: ctx.projectId,
    data: d,
    filter,
    q,
    sel,
    canWrite: ctx.canWrite,
    isPerson: ctx.isPerson,
    renaming,
  });

  function paintTop(d: LibraryResponse): void {
    if (isLibraryEmpty(d, filter, q)) {
      top.innerHTML = "";
      return;
    }
    if (!top.querySelector("#tp-lib-q"))
      top.innerHTML = toolbarHTML({ projectId: ctx.projectId, q, canWrite: ctx.canWrite });
    const chips = top.querySelector<HTMLElement>("#tp-lib-chips");
    if (chips) chips.innerHTML = chipsHTML(d, filter);
  }

  function paint(): void {
    if (!data) return;
    for (const c of allRows(data)) keys.set(c.id, c.key);
    paintTop(data);
    staleBox.innerHTML = stale ? staleHTML() : "";
    if (isLibraryEmpty(data, filter, q)) {
      list.innerHTML = emptyLibraryHTML(
        ctx.projectId,
        ctx.project?.candidates_pending ?? 0,
        ctx.canWrite,
      );
      paintBar();
      return;
    }
    list.innerHTML = listHTML(view(data));
    applyIndeterminate(list);
    paintBar();
    const input = list.querySelector<HTMLInputElement>("[data-tp-rename]");
    if (input) {
      input.focus();
      input.select();
    }
  }

  function paintSelection(): void {
    for (const row of list.querySelectorAll<HTMLElement>("[data-tp-row]")) {
      const box = row.querySelector<HTMLInputElement>("[data-tp-pick]");
      if (box) box.checked = sel.has(row.dataset.tpRow ?? "");
    }
    for (const box of list.querySelectorAll<HTMLInputElement>("[data-tp-group]")) {
      const st = sel.groupState((box.dataset.tpGroup ?? "").split(",").filter(Boolean));
      box.checked = st === "all";
      box.indeterminate = st === "some";
    }
    paintBar();
  }

  function paintBar(): void {
    const env = data?.primary_environment ?? null;
    const canRun = ctx.canWrite && Boolean(env);
    const why = !ctx.canWrite
      ? t("tests.common.viewer")
      : !env
        ? t("tests.library.no_env")
        : undefined;
    const html = selectionBarHTML(sel.size, canRun, why);
    if (bar.dataset.sig !== html) {
      bar.innerHTML = html;
      bar.dataset.sig = html;
      watchBar();
    }
    document.body.classList.toggle("tp-has-bar", sel.size > 0);
    measureLift();
  }

  let liftFrame = 0;
  let barObserver: ResizeObserver | null = null;
  function measureLift(): void {
    const el = bar.querySelector<HTMLElement>(".tp-selbar");
    if (!el) {
      document.body.style.removeProperty("--tp-bar-lift");
      return;
    }
    const px = barLift(el.getBoundingClientRect(), window.innerHeight);
    document.body.style.setProperty("--tp-bar-lift", `${px}px`);
  }
  function queueLift(): void {
    if (liftFrame || !sel.size) return;
    liftFrame = window.requestAnimationFrame(() => {
      liftFrame = 0;
      measureLift();
    });
  }
  function watchBar(): void {
    barObserver?.disconnect();
    const el = bar.querySelector<HTMLElement>(".tp-selbar");
    if (!el || typeof ResizeObserver === "undefined") return;
    barObserver = new ResizeObserver(queueLift);
    barObserver.observe(el);
  }
  window.addEventListener("scroll", queueLift, { passive: true, signal: ctx.signal });
  window.addEventListener("resize", queueLift, { signal: ctx.signal });

  async function load(): Promise<void> {
    const mine = ++seq;
    if (!data) list.innerHTML = loadingHTML("rows");
    try {
      const res = await getLibrary(ctx.projectId, filter, q);
      if (mine !== seq || ctx.signal.aborted) return;
      data = res;
      stale = false;
      ctx.setTabCount("library", res.counts.all);
      paint();
    } catch (err) {
      if (mine !== seq || ctx.signal.aborted) return;
      if (data) {
        stale = true;
        paint();
      } else list.innerHTML = loadErrorHTML(err, "data-tp-retry-lib");
    }
  }

  function setParams(next: { filter?: LibraryFilter; q?: string }): void {
    const f = next.filter ?? filter;
    const text = (next.q ?? q).trim();
    ctx.go(
      { tab: "library", params: { filter: f === "all" ? null : f, q: text || null } },
      { replace: true },
    );
  }

  async function newFeature(): Promise<void> {
    const r = await confirmDialog({
      title: t("tests.library.feature.new_title"),
      confirmLabel: t("tests.library.feature.create"),
      icon: "plus",
      bodyHTML: fieldHTML({
        label: t("tests.library.feature.name"),
        for: "tp-feat-name",
        control: inputHTML({
          attrs: {
            id: "tp-feat-name",
            name: "name",
            required: true,
            placeholder: t("tests.library.feature.name_placeholder"),
            maxlength: 80,
            autocomplete: "off",
          },
        }),
      }),
      action: async (values) => {
        const name = String(values.name).trim();
        if (!name) throw new Error(t("tests.library.feature.name_required"));
        await createFeature(ctx.projectId, { name });
      },
    });
    if (r.ok) {
      ctx.toast(t("tests.library.feature.created", { name: String(r.values.name).trim() }), "ok");
      void load();
    }
  }

  async function saveRename(input: HTMLInputElement): Promise<void> {
    const id = input.dataset.tpRename ?? "";
    const f = data?.features.find((x) => x.id === id);
    const name = input.value.trim();
    if (!f || !name || name === f.name) {
      renaming = "";
      paint();
      return;
    }
    input.disabled = true;
    try {
      await updateFeature(id, { name });
      renaming = "";
      void load();
    } catch (err) {
      input.disabled = false;
      input.focus();
      ctx.toast(errorText(err), "err");
    }
  }

  async function featureAct(f: LibraryFeature, act: string): Promise<void> {
    try {
      if (act === "rename") {
        renaming = f.id;
        paint();
        return;
      }
      if (act === "critical" || act === "uncritical") {
        await updateFeature(f.id, { critical: act === "critical" });
        void load();
        return;
      }
      if (act === "delete") {
        const ok = await confirmDialog({
          title: t("tests.library.feature.delete_title", { name: f.name }),
          message: deleteMessage(f.total),
          confirmLabel: t("tests.library.feature.delete_confirm"),
          danger: true,
        });
        if (!ok) return;
        await deleteFeature(f.id);
        ctx.toast(t("tests.library.feature.deleted", { name: f.name }), "ok");
        void load();
      }
    } catch (err) {
      ctx.toast(errorText(err), "err");
    }
  }

  function openFeatureMenu(btn: HTMLElement): void {
    if (btn.nextElementSibling?.classList.contains("menu")) return;
    const f = data?.features.find((x) => x.id === btn.dataset.tpFeatMore);
    if (!f || !data) return;
    const id = `tp-feat-menu-${f.id}`;
    btn.insertAdjacentHTML(
      "afterend",
      menuHTML(featureMenuEntries(f, view(data)), {
        id,
        label: t("tests.library.feature.more", { name: f.name }),
        floating: true,
      }),
    );
    const menu = document.getElementById(id);
    if (!menu) return;
    const handle = bindMenu(menu, btn, {
      signal: ctx.signal,
      onSelect: (item) => void featureAct(f, item.dataset.tpFeatAct ?? ""),
    });
    handle.open();
  }

  async function runPicked(btn: HTMLButtonElement): Promise<void> {
    const env = data?.primary_environment;
    if (!env || !sel.size) return;
    const ids = sel.ids();
    btn.disabled = true;
    btn.textContent = t("tests.common.running");
    try {
      await runCases(env.id, ids);
      ctx.toast(t("tests.library.run_started", { count: ids.length, env: env.label }), "ok", {
        href: routeURL({ project: ctx.projectId, tab: "runs" }),
        label: t("tests.library.see_runs"),
      });
      sel.clear();
    } catch (err) {
      ctx.toast(errorText(err), "err");
      btn.disabled = false;
      btn.textContent = t("tests.common.run_now");
    }
  }

  host.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-tp-retry-lib]")) {
        void load();
        return;
      }
      const chip = el.closest<HTMLElement>("[data-tp-filter]");
      if (chip) {
        const next = chip.dataset.tpFilter as LibraryFilter;
        setChipsPressed(top, next, "tp-filter");
        setParams({ filter: next });
        return;
      }
      if (el.closest("[data-tp-feat-new]")) {
        void newFeature();
        return;
      }
      const more = el.closest<HTMLElement>("[data-tp-feat-more]");
      if (more) {
        openFeatureMenu(more);
        return;
      }
      const approve = el.closest<HTMLElement>("[data-tp-feat-approve]");
      if (approve) {
        const id = approve.dataset.tpFeatApprove ?? "";
        updateFeature(id, { status: "active" }).then(
          () => void load(),
          (err: unknown) => ctx.toast(errorText(err), "err"),
        );
        return;
      }
      const cols = el.closest<HTMLElement>("[data-tp-bar-cols]");
      if (cols) {
        openCollectionsMenu(cols, sel.ids(), ctx, {
          keys: Object.fromEntries(keys),
          onDone: () => void load(),
        });
        return;
      }
      const run = el.closest<HTMLButtonElement>("[data-tp-bar-run]");
      if (run) {
        void runPicked(run);
        return;
      }
      if (el.closest("[data-tp-bar-clear]")) sel.clear();
    },
    { signal: ctx.signal },
  );

  host.addEventListener(
    "change",
    (e) => {
      const el = e.target as HTMLInputElement;
      if (el.dataset.tpPick) sel.toggle(el.dataset.tpPick);
      else if (el.dataset.tpGroup) sel.toggleGroup(el.dataset.tpGroup.split(",").filter(Boolean));
    },
    { signal: ctx.signal },
  );

  host.addEventListener(
    "input",
    (e) => {
      const el = e.target as HTMLInputElement;
      if (el.id !== "tp-lib-q") return;
      window.clearTimeout(typing);
      typing = window.setTimeout(() => setParams({ q: el.value }), SEARCH_MS);
    },
    { signal: ctx.signal },
  );

  host.addEventListener(
    "keydown",
    (e) => {
      const el = e.target as HTMLInputElement;
      if (!el.dataset.tpRename) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void saveRename(el);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        renaming = "";
        paint();
      }
    },
    { signal: ctx.signal },
  );

  void load();

  return {
    destroy() {
      window.clearTimeout(typing);
      window.cancelAnimationFrame(liftFrame);
      barObserver?.disconnect();
      document.body.classList.remove("tp-has-bar");
      document.body.style.removeProperty("--tp-bar-lift");
    },
    onRoute(r) {
      const nf = filterOf(r.params);
      const nq = r.params.get("q") ?? "";
      if (nf === filter && nq.trim() === q.trim() && data) return;
      filter = nf;
      q = nq;
      void load();
    },
    onEscape() {
      if (renaming) {
        renaming = "";
        paint();
        return true;
      }
      if (sel.size) {
        sel.clear();
        return true;
      }
      return false;
    },
    refresh: () => void load(),
  };
}

export const tab: TabDef = { id: "library", mount };

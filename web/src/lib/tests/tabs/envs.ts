// Entornos y cuentas: where the project's tests run, and the test accounts its cases asked for.

import { t } from "../../../i18n";
import { sandboxReasonHTML } from "../../evidence-html";
import { envKind, envLabel, permission } from "../../evidence-view";
import { taskAnchor } from "../../test-cases";
import {
  getAccountRequests,
  listEnvironments,
  type AccountRequest,
  type AccountRequestsResponse,
  type Environment,
} from "../../tests-api";
import { badgeHTML } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { panelHTML } from "../../ui/panel";
import { tagHTML } from "../../ui/tag";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { openEnvModal } from "../modals/env-modal";
import { metaInlineHTML } from "../steps-view";
import { loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

export interface EnvsView {
  envs: Environment[];
  accounts: AccountRequestsResponse | null;
  canWrite: boolean;
  canAdmin: boolean;
}

function spans(parts: string[]): string {
  return parts
    .filter(Boolean)
    .map((p) => `<span>${esc(p)}</span>`)
    .join("");
}

export function envLineAndBadge(
  env: Environment,
  canAdmin: boolean,
): { line: string[]; badge: string; why: string } {
  if (envKind(env) === "sandbox") {
    const s = env.sandbox;
    const line = [t("tests.envs.sandbox_line")];
    // A short badge; the reason and its fix go under the row, once.
    if (s && !s.available) {
      return {
        line,
        badge: badgeHTML(t("tests.envs.unavailable"), "warn", { shape: "pill" }),
        why: sandboxReasonHTML(s.reason, s.init_script_url, canAdmin),
      };
    }
    return { line, badge: badgeHTML(t("tests.envs.available"), "ok", { shape: "pill" }), why: "" };
  }
  if (!env.base_url) {
    return {
      line: [t("tests.envs.no_url_line")],
      badge: badgeHTML(t("tests.envs.no_url"), "warn", { shape: "pill" }),
      why: "",
    };
  }
  let host = env.base_url;
  try {
    host = new URL(env.base_url).host;
  } catch {
    // keep the raw value
  }
  const parts = [host, t("tests.envs.url_set")];
  if (env.is_production) parts.push(t("tests.envs.prod_only_safe"));
  return {
    line: parts,
    badge: badgeHTML(t("tests.envs.ready"), "ok", { shape: "pill" }),
    why: "",
  };
}

export function envRowHTML(env: Environment, v: EnvsView): string {
  const { line, badge, why } = envLineAndBadge(env, v.canAdmin);
  const cols = env.collections.length
    ? `<span class="tp-erow-cols">${env.collections
        .map((c) => tagHTML(c.name, { size: "sm", tone: "muted" }))
        .join("")}</span>`
    : "";
  const edit = permission(env, "edit");
  const action = v.canWrite
    ? buttonHTML({
        label: edit.allowed ? t("tests.envs.edit") : t("tests.envs.see"),
        size: "sm",
        variant: "ghost",
        attrs: { "data-tp-env-edit": env.id },
      })
    : "";
  return (
    `<div class="tp-erow" data-tp-env-row="${esc(env.id)}">` +
    `<div class="tp-erow-main"><b>${esc(envLabel(env))}</b>${metaInlineHTML(line)}${cols}</div>` +
    `<div class="tp-erow-side">${badge}${action}</div>` +
    (why ? `<div class="tp-erow-why">${why}</div>` : "") +
    `</div>`
  );
}

export function accountRowHTML(r: AccountRequest, envs: Environment[]): string {
  const envNames = r.enabled_on
    .map((id) => envs.find((e) => e.id === id))
    .filter((e): e is Environment => Boolean(e))
    .map((e) => envLabel(e));
  const meta = spans([
    r.kind === "third_party_account" ? t("tests.envs.third_party") : "",
    ...envNames,
  ]);
  const tasks = r.tasks
    .map(
      (x) =>
        `<span><a href="${esc(taskAnchor(x.id, x.board_id, "tests"))}">${esc(x.key)}</a></span>`,
    )
    .join("");
  const badge = r.enabled
    ? badgeHTML(t("tests.envs.enabled"), "ok", { shape: "pill" })
    : badgeHTML(t("tests.envs.asked", { count: r.times }), "warn", { shape: "pill" });
  return (
    `<div class="tp-erow"><div class="tp-erow-main"><b>${esc(r.label)}</b>` +
    `<p class="tp-meta">${meta}${tasks}</p></div><div class="tp-erow-side">${badge}</div></div>`
  );
}

export function envsPanelHTML(v: EnvsView): string {
  const rows = v.envs.map((e) => envRowHTML(e, v)).join("");
  const foot = v.canWrite
    ? buttonHTML({
        label: t("tests.envs.new"),
        icon: "plus",
        size: "sm",
        attrs: { "data-tp-env-new": "" },
      })
    : undefined;
  return panelHTML({
    title: t("tests.envs.envs_title"),
    aside: t("tests.envs.envs_aside"),
    bodyHTML: rows
      ? `<div class="tp-erows">${rows}</div>`
      : emptyStateHTML({ size: "inline", body: t("tests.envs.no_envs") }),
    footHTML: foot,
    cls: "tp-panel tp-envs-left",
  });
}

export function accountsPanelHTML(v: EnvsView): string {
  const a = v.accounts;
  const rows = a?.requests.map((r) => accountRowHTML(r, v.envs)).join("") ?? "";
  const foot = a
    ? buttonHTML({
        label: t("tests.envs.new_account"),
        size: "sm",
        href: a.credentials_url || "/credentials/",
      })
    : undefined;
  return panelHTML({
    title: t("tests.envs.accounts_title"),
    aside: t("tests.envs.accounts_aside"),
    bodyHTML: rows
      ? `<div class="tp-erows">${rows}</div>`
      : emptyStateHTML({ size: "inline", body: t("tests.envs.no_accounts") }),
    footHTML: foot,
    cls: "tp-panel tp-envs-right",
  });
}

export function envsHTML(v: EnvsView): string {
  return `<div class="tp-envs">${envsPanelHTML(v)}${accountsPanelHTML(v)}</div>`;
}

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  let envs: Environment[] | null = null;
  let accounts: AccountRequestsResponse | null = null;
  let stale = false;
  let seq = 0;
  let highlight = ctx.route.params.get("env") ?? "";

  host.innerHTML = loadingHTML("rows");

  const view = (): EnvsView => ({
    envs: envs ?? [],
    accounts,
    canWrite: ctx.canWrite,
    canAdmin: ctx.canAdmin,
  });

  function paint(): void {
    if (!envs) return;
    host.innerHTML = (stale ? staleHTML() : "") + envsHTML(view());
    if (highlight) {
      const row = host.querySelector<HTMLElement>(`[data-tp-env-row="${CSS.escape(highlight)}"]`);
      highlight = "";
      if (row) {
        row.scrollIntoView({ block: "center" });
        row.classList.add("tp-erow-hl");
        row.addEventListener("animationend", () => row.classList.remove("tp-erow-hl"), {
          once: true,
        });
      }
    }
  }

  async function load(): Promise<void> {
    const mine = ++seq;
    const project = ctx.projectId === "none" ? undefined : ctx.projectId;
    try {
      const [e, a] = await Promise.all([
        listEnvironments(project),
        project ? getAccountRequests(project).catch(() => null) : Promise.resolve(null),
      ]);
      if (mine !== seq || ctx.signal.aborted) return;
      envs = project ? e.environments : e.environments.filter((x) => !x.project_id);
      accounts = a;
      stale = false;
      paint();
    } catch (err) {
      if (mine !== seq || ctx.signal.aborted) return;
      if (envs) {
        stale = true;
        paint();
      } else host.innerHTML = loadErrorHTML(err, "data-tp-retry-envs");
    }
  }

  const modalCtx = () => ({
    projectId: ctx.projectId,
    projectName: ctx.project?.name ?? "",
    canWrite: ctx.canWrite,
    canAdmin: ctx.canAdmin,
    toast: ctx.toast,
    onSaved: () => void load(),
  });

  host.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-tp-retry-envs]")) {
        host.innerHTML = loadingHTML("rows");
        void load();
        return;
      }
      const edit = el.closest<HTMLElement>("[data-tp-env-edit]");
      if (edit) {
        const env = envs?.find((x) => x.id === edit.dataset.tpEnvEdit);
        if (env) openEnvModal(env, modalCtx());
        return;
      }
      if (el.closest("[data-tp-env-new]")) openEnvModal(null, modalCtx());
    },
    { signal: ctx.signal },
  );

  void load();

  return {
    destroy: () => undefined,
    onRoute(r) {
      const env = r.params.get("env") ?? "";
      if (env) {
        highlight = env;
        paint();
      }
    },
    refresh: () => void load(),
  };
}

export const tab: TabDef = { id: "envs", mount };

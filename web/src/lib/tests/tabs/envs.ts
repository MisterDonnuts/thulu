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
import {
  accountsOn,
  listTestAccounts,
  openAccountModal,
  type TestAccount,
} from "../../test-accounts";
import { badgeHTML } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { flashEl } from "../../ui/flash";
import { groupHeadHTML, listRowHTML } from "../../ui/list-row";
import { metaLineHTML, type MetaPart } from "../../ui/meta";
import { panelHTML } from "../../ui/panel";
import { tagHTML } from "../../ui/tag";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { openEnvModal } from "../modals/env-modal";
import { loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

export interface EnvsView {
  envs: Environment[];
  accounts: AccountRequestsResponse | null;
  testAccounts?: TestAccount[] | null;
  canWrite: boolean;
  canAdmin: boolean;
}

export function envLineAndBadge(
  env: Environment,
  canAdmin: boolean,
): { line: string[]; badge: string; why: string } {
  if (envKind(env) === "sandbox") {
    const s = env.sandbox;
    const line = [t("tests.envs.sandbox_line")];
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
  let host: string;
  try {
    host = new URL(env.base_url).host;
  } catch {
    host = env.base_url;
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
  const tags = env.collections.map((c) => tagHTML(c.name, { size: "sm", tone: "muted" })).join("");
  const edit = permission(env, "edit");
  const action = v.canWrite
    ? buttonHTML({
        label: edit.allowed ? t("tests.envs.edit") : t("tests.envs.see"),
        size: "sm",
        variant: "ghost",
        attrs: { "data-tp-env-edit": env.id },
      })
    : "";
  const row = listRowHTML({
    title: envLabel(env),
    metaHTML: metaLineHTML(line, { tag: "span" }),
    tagsHTML: tags,
    asideHTML: badge,
    actionsHTML: action,
  });
  return (
    `<div data-tp-env-row="${esc(env.id)}">${row}` +
    `${why ? `<div class="tp-erow-why">${why}</div>` : ""}</div>`
  );
}

export function accountRowHTML(r: AccountRequest, envs: Environment[], canWrite = false): string {
  const envNames = r.enabled_on
    .map((id) => envs.find((e) => e.id === id))
    .filter((e): e is Environment => Boolean(e))
    .map((e) => envLabel(e));
  const meta: MetaPart[] = [
    r.kind === "third_party_account" ? t("tests.envs.third_party") : "",
    ...envNames,
    ...r.tasks.map((x) => ({ text: x.key, href: taskAnchor(x.id, x.board_id, "tests") })),
  ];
  const badge = r.enabled
    ? badgeHTML(t("tests.envs.enabled"), "ok", { shape: "pill" })
    : badgeHTML(t("tests.envs.asked", { count: r.times }), "warn", { shape: "pill" });
  const create =
    !r.enabled && canWrite
      ? buttonHTML({
          label: t("tests.envs.create_account"),
          size: "sm",
          variant: "ghost",
          attrs: { "data-tp-acct-from": r.label },
        })
      : "";
  return listRowHTML({
    title: r.label,
    wrap: "all",
    metaHTML: metaLineHTML(meta, { tag: "span" }),
    asideHTML: badge,
    actionsHTML: create,
  });
}

export function testAccountRowHTML(a: TestAccount, envs: Environment[], canWrite: boolean): string {
  const here = envs.filter((e) => a.environment_ids.includes(e.id)).map((e) => envLabel(e));
  const elsewhere = a.environment_ids.length - here.length;
  const meta: MetaPart[] = [
    ...here,
    elsewhere > 0 ? t("tests.envs.account_elsewhere", { count: elsewhere }) : "",
    { text: a.secret_names.join(", "), mono: true },
  ];
  const badge = a.environment_ids.length
    ? ""
    : badgeHTML(t("tests.envs.account_unlinked"), "warn", { shape: "pill" });
  const action = buttonHTML({
    label: canWrite ? t("tests.envs.edit") : t("tests.envs.see"),
    size: "sm",
    variant: "ghost",
    attrs: { "data-tp-acct-edit": a.id },
  });
  return listRowHTML({
    title: a.name,
    metaHTML: metaLineHTML(meta, { tag: "span" }),
    asideHTML: badge,
    actionsHTML: action,
    attrs: { "data-tp-acct-row": a.id },
  });
}

export function shownAccounts(
  accounts: readonly TestAccount[],
  envs: Environment[],
): TestAccount[] {
  const on = new Set(
    accountsOn(
      accounts,
      envs.map((e) => e.id),
    ).map((a) => a.id),
  );
  return accounts.filter((a) => on.has(a.id) || !a.environment_ids.length);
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
      ? `<div class="row-list">${rows}</div>`
      : emptyStateHTML({ size: "inline", body: t("tests.envs.no_envs") }),
    flush: true,
    footHTML: foot,
    cls: "tp-panel",
  });
}

export function accountsPanelHTML(v: EnvsView): string {
  const mine = shownAccounts(v.testAccounts ?? [], v.envs)
    .map((a) => testAccountRowHTML(a, v.envs, v.canWrite))
    .join("");
  const asked = (v.accounts?.requests ?? [])
    .map((r) => accountRowHTML(r, v.envs, v.canWrite))
    .join("");
  const body =
    (mine ? `<div class="row-list">${mine}</div>` : "") +
    (asked
      ? groupHeadHTML({ title: t("tests.envs.asked_title"), level: 3, band: Boolean(mine) }) +
        `<div class="row-list">${asked}</div>`
      : "");
  const foot = v.canWrite
    ? buttonHTML({
        label: t("tests.envs.new_account"),
        icon: "plus",
        size: "sm",
        attrs: { "data-tp-acct-new": "" },
      })
    : undefined;
  return panelHTML({
    title: t("tests.envs.accounts_title"),
    aside: t("tests.envs.accounts_aside"),
    bodyHTML: body || emptyStateHTML({ size: "inline", body: t("tests.envs.no_accounts") }),
    flush: true,
    footHTML: foot,
    cls: "tp-panel",
  });
}

export function envsHTML(v: EnvsView): string {
  return `<div class="tp-envs">${envsPanelHTML(v)}${accountsPanelHTML(v)}</div>`;
}

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  let envs: Environment[] | null = null;
  let accounts: AccountRequestsResponse | null = null;
  let testAccounts: TestAccount[] | null = null;
  let stale = false;
  let seq = 0;
  let highlight = ctx.route.params.get("env") ?? "";

  host.innerHTML = loadingHTML("rows");

  const view = (): EnvsView => ({
    envs: envs ?? [],
    accounts,
    testAccounts,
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
        flashEl(row);
      }
    }
  }

  async function load(): Promise<void> {
    const mine = ++seq;
    const project = ctx.projectId === "none" ? undefined : ctx.projectId;
    try {
      const [e, a, ta] = await Promise.all([
        listEnvironments(project),
        project ? getAccountRequests(project).catch(() => null) : Promise.resolve(null),
        listTestAccounts().catch(() => null),
      ]);
      if (mine !== seq || ctx.signal.aborted) return;
      envs = project ? e.environments : e.environments.filter((x) => !x.project_id);
      accounts = a;
      testAccounts = ta;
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
      if (el.closest("[data-tp-env-new]")) {
        openEnvModal(null, modalCtx());
        return;
      }
      const accountCtx = {
        envs: envs ?? [],
        canWrite: ctx.canWrite,
        toast: (msg: string) => ctx.toast(msg),
        onSaved: () => void load(),
      };
      const editAcct = el.closest<HTMLElement>("[data-tp-acct-edit]");
      if (editAcct) {
        const account = testAccounts?.find((a) => a.id === editAcct.dataset.tpAcctEdit);
        if (account) openAccountModal({ ...accountCtx, account });
        return;
      }
      const from = el.closest<HTMLElement>("[data-tp-acct-from]");
      if (from) {
        openAccountModal({ ...accountCtx, name: from.dataset.tpAcctFrom });
        return;
      }
      if (el.closest("[data-tp-acct-new]")) openAccountModal(accountCtx);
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

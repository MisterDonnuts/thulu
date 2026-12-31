import { t } from "../i18n";
import { roleWithin } from "./api-keys";
import { sessionInfo } from "./auth";
import { envLabel } from "./evidence-view";
import { listEnvironments, type Environment } from "./tests-api";
import { listTestAccounts, openAccountModal, type TestAccount } from "./test-accounts";
import { badgeHTML } from "./ui/badge";
import { esc } from "./ui/dom";
import { emptyStateHTML } from "./ui/empty";
import { listRowsHTML } from "./ui/list-row";
import { tagHTML } from "./ui/tag";

export function accountListHTML(
  accounts: readonly TestAccount[],
  envs: readonly Environment[],
  canWrite: boolean,
): string {
  if (!accounts.length)
    return emptyStateHTML({
      size: "inline",
      icon: "tt-shield",
      title: t("lib.test_accounts.panel.empty_title"),
      body: t("lib.test_accounts.panel.empty"),
    });
  const label = (id: string) => {
    const e = envs.find((x) => x.id === id);
    if (!e) return null;
    return e.project_name ? `${e.project_name} · ${envLabel(e)}` : envLabel(e);
  };
  return listRowsHTML(
    accounts.map((a) => {
      const names = a.environment_ids.map(label).filter((x): x is string => Boolean(x));
      return {
        title: a.name,
        badgesHTML: a.environment_ids.length
          ? ""
          : badgeHTML(t("lib.test_accounts.panel.unlinked"), "warn", { shape: "pill" }),
        metaHTML: `<span class="mono">${esc(a.secret_names.join(", "))}</span>`,
        tagsHTML: names.map((n) => tagHTML(n, { size: "sm", tone: "muted" })).join(""),
        actions: [
          {
            label: canWrite ? t("lib.test_accounts.panel.edit") : t("lib.test_accounts.panel.see"),
            variant: "ghost",
            attrs: { "data-ta-edit": a.id },
          },
        ],
        attrs: { "data-ta-row": a.id },
      };
    }),
    { cls: "ta-list" },
  );
}

export interface AccountsPanel {
  refresh: () => Promise<void>;
}

export function mountTestAccountsPanel(
  host: HTMLElement,
  newButton: HTMLButtonElement | null,
  opts: { signal: AbortSignal; toast: (msg: string) => void; onCount?: (n: number) => void },
): AccountsPanel {
  let accounts: TestAccount[] = [];
  let envs: Environment[] = [];
  let canWrite = false;

  function paint(): void {
    host.innerHTML = accountListHTML(accounts, envs, canWrite);
    if (newButton) newButton.hidden = !canWrite;
    opts.onCount?.(accounts.length);
  }

  async function refresh(): Promise<void> {
    try {
      const [a, e, me] = await Promise.all([
        listTestAccounts(),
        listEnvironments().then((r) => r.environments),
        sessionInfo().catch(() => null),
      ]);
      if (opts.signal.aborted) return;
      accounts = a;
      envs = e;
      canWrite = roleWithin("developer", me?.role);
      paint();
    } catch (err) {
      if (opts.signal.aborted) return;
      host.innerHTML = emptyStateHTML({
        size: "inline",
        tone: "danger",
        icon: "alert",
        title: t("lib.test_accounts.panel.load_error"),
        body: err instanceof Error ? err.message : "",
      });
    }
  }

  const open = (account: TestAccount | null) =>
    openAccountModal({
      account,
      envs,
      canWrite,
      toast: opts.toast,
      onSaved: () => void refresh(),
    });

  host.addEventListener(
    "click",
    (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>("[data-ta-edit]")?.dataset.taEdit;
      const account = accounts.find((a) => a.id === id);
      if (account) open(account);
    },
    { signal: opts.signal },
  );
  newButton?.addEventListener("click", () => open(null), { signal: opts.signal });

  void refresh();
  return { refresh };
}

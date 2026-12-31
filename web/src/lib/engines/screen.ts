import { t } from "../../i18n";
import { api, ApiError } from "../api";
import { roleWithin } from "../api-keys";
import { sessionInfo } from "../auth";
import type { AgentLite, EngineInfo, LLMProfile } from "../llm-profiles";
import { loadRunnersOrOff } from "../runners";
import { confirmDialog } from "../ui/confirm";
import { $ } from "../ui/dom";
import { setFoldOpen } from "../ui/fold";
import { bindMenu } from "../ui/menu";
import { makeToast } from "../ui/toast";
import { engineName } from "./account";
import { mountJevSettings } from "./jev";
import { mountLimits } from "./limits";
import {
  defaultFollowers,
  engineErrorHTML,
  engineFoldKey,
  engineListHTML,
  engineLoadingHTML,
  engineMenusHTML,
  memberListHTML,
  profileUsers,
  type EnginesView,
} from "./list";
import {
  actOnLogin,
  bindEngineLogins,
  engineLogins,
  engineLoginsProblem,
  loadEngineLogins,
} from "./logins";
import { mountProfileDialog, type SavedProfile } from "./profile-dialog";
import { mountEngineVersions } from "./versions";

type Loaded = Pick<EnginesView, "engines" | "profiles" | "agents" | "runners">;

export interface EnginesScreen {
  show(): Promise<void>;
  poll(): Promise<void>;
  dirty(): boolean;
}

export function mountEngines(signal: AbortSignal): EnginesScreen {
  const host = $("engines-list");
  const menus = $("engines-menus");
  const toast = makeToast(3500);
  let data: Loaded | null = null;
  let access: "admin" | "member" = "admin";
  let canLogin = false;
  let failed = "";
  let shown = "";
  let shownMenus = "";
  let menuOpen = false;
  let menuBinds = new AbortController();
  signal.addEventListener("abort", () => menuBinds.abort(), { once: true });

  const versions = mountEngineVersions({ signal, toast, onChange: () => paint() });
  bindEngineLogins({ onChange: () => paint(), labelOf });
  const jev = mountJevSettings($("engines-tests"), $("engines-jev"), {
    toast: (msg) => toast(msg, "ok"),
  });
  const limits = mountLimits($("engines-limits"), $("engines-limit-rows"), { toast });
  const openProfile = mountProfileDialog({ signal, onSaved });

  function labelOf(engine: string): string {
    return data?.engines.find((e) => e.name === engine)?.label ?? engineName(engine);
  }

  function view(): EnginesView | null {
    return (
      data && {
        ...data,
        versions: versions.view(),
        versionsProblem: versions.problem(),
        checking: versions.checking(),
        logins: engineLogins(),
        loginsProblem: engineLoginsProblem(),
        canLogin,
      }
    );
  }

  function html(): string {
    if (access === "member")
      return memberListHTML(
        { logins: engineLogins(), loginsProblem: engineLoginsProblem(), canLogin },
        labelOf,
      );
    const v = view();
    if (v) return engineListHTML(v);
    return failed ? engineErrorHTML(failed) : engineLoadingHTML();
  }

  function paint(): void {
    if (menuOpen) return;
    const next = html();
    const v = access === "admin" ? view() : null;
    const nextMenus = v ? engineMenusHTML(v) : "";
    if (next === shown && nextMenus === shownMenus) return;
    const focused = focusMark();
    shown = next;
    shownMenus = nextMenus;
    host.innerHTML = next;
    menus.innerHTML = nextMenus;
    bindMenus();
    if (focused) restoreFocus(focused);
  }

  interface FocusMark {
    control: string;
    fold: string;
  }

  function focusMark(): FocusMark | null {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || !host.contains(el)) return null;
    const attrs = Object.entries(el.dataset).map(([name, value]) => {
      const attr = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      return `[data-${attr}="${CSS.escape(value ?? "")}"]`;
    });
    const key = el.closest<HTMLElement>("[data-fold]")?.dataset.fold ?? "";
    return {
      control: attrs.join(""),
      fold: key ? `[data-fold="${CSS.escape(key)}"] .fold-toggle` : "",
    };
  }

  function restoreFocus(mark: FocusMark): void {
    const find = (selector: string): HTMLElement | null =>
      selector ? host.querySelector<HTMLElement>(selector) : null;
    (find(mark.control) ?? find(mark.fold))?.focus({ preventScroll: true });
  }

  function bindMenus(): void {
    menuBinds.abort();
    menuBinds = new AbortController();
    host.querySelectorAll<HTMLElement>("[data-menu]").forEach((trigger) => {
      const menu = document.getElementById(trigger.dataset.menu ?? "");
      if (!menu) return;
      bindMenu(menu, trigger, {
        signal: menuBinds.signal,
        onOpen: () => (menuOpen = true),
        onClose: () => {
          menuOpen = false;
          queueMicrotask(paint);
        },
        onSelect: (item) => act(item.dataset),
      });
    });
  }

  host.addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-eng]");
    if (el) act(el.dataset);
  });

  function act(d: DOMStringMap): void {
    if (d.eng === "reload") {
      failed = "";
      paint();
      void load();
      return;
    }
    versions.act(d);
    actOnLogin(d);
    if (!data) return;
    const p = data.profiles.find((x) => x.id === d.id);
    const engine = data.engines.find((e) => e.name === (p?.engine ?? d.engine));
    if (!engine) return;
    if (d.eng === "add" || (d.eng === "edit" && p))
      openProfile({
        engine,
        editing: d.eng === "edit" ? (p ?? null) : null,
        profiles: data.profiles,
        runners: data.runners,
      });
    if (!p) return;
    if (d.eng === "check") void recheck(p);
    if (d.eng === "make-default") void makeDefault(p);
    if (d.eng === "delete") void remove(p, engine);
  }

  async function load(): Promise<void> {
    try {
      const [engines, profiles, agents, runners] = await Promise.all([
        api.get<{ engines: EngineInfo[] | null }>("/engines"),
        api.get<{ profiles: LLMProfile[] | null }>("/llm-profiles"),
        api.get<AgentLite[] | null>("/types").catch(() => null),
        loadRunnersOrOff(),
      ]);
      data = {
        engines: engines.engines ?? [],
        profiles: profiles.profiles ?? [],
        agents: agents ?? data?.agents ?? [],
        runners,
      };
      access = "admin";
      failed = "";
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        access = "member";
        data = null;
      }
      failed =
        err instanceof ApiError && err.message ? err.message : t("settings.llm.errors.no_answer");
    }
    paint();
  }

  function keyToast(name: string, p: LLMProfile): void {
    if (p.key_state === "invalid")
      toast(t("settings.llm.toasts.key_invalid", { name }), "err", 6000);
    else if (p.key_state === "unreachable")
      toast(t("settings.llm.toasts.key_unreachable", { name }), "err", 6000);
  }

  function onSaved(s: SavedProfile): void {
    const { name } = s.profile;
    if (s.created) setFoldOpen(engineFoldKey(s.engine.name), true);
    toast(
      s.created
        ? t("settings.llm.toasts.created", { name })
        : t("settings.llm.toasts.saved", { name }),
      "ok",
    );
    if (s.created || s.keySent) keyToast(name, s.profile);
    void load();
  }

  const errText = (err: unknown, fallback: string) =>
    err instanceof ApiError && err.message ? err.message : fallback;

  const path = (p: LLMProfile) => `/llm-profiles/${encodeURIComponent(p.id)}`;

  async function recheck(p: LLMProfile): Promise<void> {
    try {
      const out = await api.post<LLMProfile>(`${path(p)}/check`, {});
      if (out.key_state === "valid")
        toast(t("settings.llm.toasts.key_valid", { name: p.name }), "ok");
      else keyToast(p.name, out);
      await load();
    } catch (err) {
      toast(errText(err, t("settings.llm.errors.check_failed")), "err");
    }
  }

  async function makeDefault(p: LLMProfile): Promise<void> {
    const v = view();
    const count = v ? defaultFollowers(v, p.engine).length : 0;
    const ok = await confirmDialog({
      title: t("settings.llm.confirm.make_default_title", { name: p.name }),
      message: count
        ? t("settings.llm.confirm.make_default_switch", { count })
        : t("settings.llm.confirm.make_default_none"),
      confirmLabel: t("settings.llm.buttons.make_default"),
      action: () => api.patch(path(p), { is_default: true }),
    });
    if (!ok) return;
    toast(t("settings.llm.toasts.now_default", { name: p.name }), "ok");
    await load();
  }

  async function remove(p: LLMProfile, engine: EngineInfo): Promise<void> {
    const bound = p.bound_agents ?? [];
    if (bound.length) {
      toast(
        t("settings.llm.errors.profile_in_use", { name: p.name, agents: bound.join(", ") }),
        "err",
        5000,
      );
      return;
    }
    const v = view();
    const count = v ? profileUsers(p, v).length : 0;
    const message = !p.is_default
      ? p.runner_id
        ? t("settings.llm.confirm.delete_machine")
        : t("settings.llm.confirm.delete_other")
      : engine.host_fallback
        ? t("settings.llm.confirm.delete_default", { engine: engine.label })
        : count
          ? t("settings.llm.confirm.delete_default_blocked", { count })
          : t("settings.llm.confirm.delete_default_unused", { engine: engine.label });
    const ok = await confirmDialog({
      title: t("settings.llm.confirm.delete_title", { name: p.name }),
      message,
      confirmLabel: t("settings.llm.confirm.delete_button"),
      danger: true,
      action: () => api.del(path(p)),
    });
    if (!ok) return;
    toast(t("settings.llm.toasts.deleted"), "ok");
    await load();
  }

  return {
    dirty: () => limits.dirty() || jev.dirty(),
    async show() {
      paint();
      const role = (await sessionInfo())?.role;
      canLogin = roleWithin("developer", role);
      await Promise.all([
        load(),
        versions.load(),
        loadEngineLogins(),
        jev.refresh(),
        limits.refresh(),
      ]);
    },
    poll: load,
  };
}

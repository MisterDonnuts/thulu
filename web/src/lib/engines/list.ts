import { t } from "../../i18n";
import { relTime } from "../activity";
import { agentLink } from "../agent-link";
import { machineName, machineTrouble, type ProfileTrouble } from "../llm-machine";
import {
  agentsOnDefault,
  canRecheck,
  effortLabel,
  isCloudProvider,
  keyNoteText,
  keyTrouble,
  providerLabel,
  type AgentLite,
  type EngineInfo,
  type LLMProfile,
} from "../llm-profiles";
import type { Runner } from "../runners";
import { badgeHTML, dotHTML, type DotTone } from "../ui/badge";
import { buttonHTML } from "../ui/button";
import { esc } from "../ui/dom";
import { foldListHTML, foldSectionHTML, type FoldOptions, type FoldTone } from "../ui/fold";
import { listRowHTML, listRowsHTML, type ListRowOptions } from "../ui/list-row";
import { menuHTML, type MenuEntry } from "../ui/menu";
import { skeletonHTML } from "../ui/skeleton";
import { loginLineHTML, type EngineLogin } from "./logins";
import { versionFootHTML, versionLinesHTML, type EngineVersions } from "./versions";

export interface EnginesView {
  engines: EngineInfo[];
  profiles: LLMProfile[];
  agents: AgentLite[];
  runners: Runner[] | null;
  versions: EngineVersions | null;
  versionsProblem: string;
  checking: boolean;
  logins: EngineLogin[];
  loginsProblem: string;
  canLogin: boolean;
}

export const engineFoldKey = (engine: string): string => `engine:${engine}`;

const engineOf = (v: EnginesView, name: string) => v.engines.find((e) => e.name === name);

const profilesOf = (v: EnginesView, engine: string) =>
  v.profiles
    .filter((p) => p.engine === engine)
    .sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default));

export function defaultFollowers(v: EnginesView, engine: string): string[] {
  return agentsOnDefault(engine, v.profiles, v.agents, v.engines);
}

export function profileUsers(p: LLMProfile, v: EnginesView): string[] {
  const bound = p.bound_agents ?? [];
  return p.is_default ? [...new Set([...bound, ...defaultFollowers(v, p.engine)])] : bound;
}

const COMPANIES: Record<string, string> = {
  anthropic: "Anthropic", // i18n-ignore a company name
  openai: "OpenAI", // i18n-ignore a company name
};

function whoAnswers(p: LLMProfile, v: EnginesView): string {
  if (p.base_url) return p.key_host ?? t("settings.llm.trouble.provider");
  const provider = p.provider ?? engineOf(v, p.engine)?.provider ?? "";
  if (isCloudProvider(provider)) return providerLabel(provider);
  return COMPANIES[provider] ?? t("settings.llm.trouble.provider");
}

const happened = (iso: string | undefined) => (iso && !iso.startsWith("0001") ? iso : "");

function keyProblem(p: LLMProfile, v: EnginesView): ProfileTrouble | null {
  const trouble = keyTrouble(p);
  if (!trouble) return null;
  if (trouble.tone === "warn")
    return {
      state: t("settings.llm.state.key_unconfirmed"),
      tone: "warn",
      html: esc(keyNoteText(p)),
    };
  const at = happened(p.refused_status ? p.refused_at : p.key_checked_at);
  const facts = { who: whoAnswers(p, v), status: p.refused_status ?? p.key_status ?? 401 };
  const cloud = isCloudProvider(p.provider);
  if (cloud || p.federation) {
    const said = at
      ? t("settings.llm.trouble.credential_when", { ...facts, when: relTime(at) })
      : t("settings.llm.trouble.credential", facts);
    const next = cloud
      ? t("settings.llm.trouble.check_cloud")
      : t("settings.llm.trouble.check_federation");
    return {
      state: t("settings.llm.state.credential_rejected"),
      tone: "danger",
      html: esc(`${said} ${next}`),
    };
  }
  return {
    state: t("settings.llm.state.key_rejected"),
    tone: "danger",
    html: esc(
      at
        ? t("settings.llm.trouble.rejected_when", { ...facts, when: relTime(at) })
        : t("settings.llm.trouble.rejected", facts),
    ),
  };
}

export function profileTrouble(p: LLMProfile, v: EnginesView): ProfileTrouble | null {
  if (!p.runner_id) return keyProblem(p, v);
  const eng = engineOf(v, p.engine);
  return machineTrouble(p, {
    runner: v.runners?.find((r) => r.id === p.runner_id),
    runnersOff: v.runners === null,
    engineLabel: eng?.label ?? p.engine,
    loginCommand: eng?.machine_login_command,
  });
}

function runsWhere(p: LLMProfile, v: EnginesView): string {
  if (p.runner_id) {
    const runner = v.runners?.find((r) => r.id === p.runner_id);
    return t("settings.llm.runs.machine", { machine: machineName(p, runner) });
  }
  if (isCloudProvider(p.provider))
    return [providerLabel(p.provider ?? ""), p.region].filter(Boolean).join(", ");
  if (p.federation) return t("settings.llm.runs.federation");
  return p.key_hint ? t("settings.llm.runs.key", { hint: p.key_hint }) : "";
}

export function runsWith(p: LLMProfile, v: EnginesView): string {
  const fallback = engineOf(v, p.engine)?.fallback_model;
  const model =
    p.model ??
    (fallback
      ? t("settings.llm.model.engine_default", { model: fallback })
      : t("settings.llm.model.none"));
  const effort = p.effort ? t("settings.llm.runs.effort", { effort: effortLabel(p.effort) }) : "";
  return [model, effort, runsWhere(p, v)].filter(Boolean).join(", ");
}

export interface EngineState {
  text: string;
  tone: FoldTone;
  dot: DotTone;
  pulse?: boolean;
}

export function engineState(e: EngineInfo, v: EnginesView): EngineState {
  const mine = profilesOf(v, e.name);
  const def = mine.find((p) => p.is_default);
  const troubles = mine.filter((p) => profileTrouble(p, v));
  if (!def) {
    const waiting = defaultFollowers(v, e.name).length;
    if (e.host_fallback)
      return { text: t("settings.llm.state.host"), tone: "neutral", dot: "neutral" };
    if (waiting && v.profiles.length)
      return {
        text: t("settings.llm.state.waiting", { count: waiting }),
        tone: "danger",
        dot: "danger",
      };
    const text = mine.length ? t("settings.llm.state.no_default") : t("settings.llm.state.none");
    return { text, tone: "muted", dot: "empty" };
  }
  const own = profileTrouble(def, v);
  if (own) return { text: own.state, tone: own.tone, dot: own.tone };
  if (troubles.length)
    return {
      text: t("settings.llm.state.troubles", { count: troubles.length }),
      tone: "warn",
      dot: "warn",
    };
  const installing = v.versions?.engines.find((x) => x.engine === e.name)?.installing;
  if (installing)
    return {
      text: t("settings.llm.state.updating", { version: installing }),
      tone: "warn",
      dot: "warn",
      pulse: true,
    };
  return { text: t("settings.llm.state.ready"), tone: "neutral", dot: "ok" };
}

export function stateHTML(s: Pick<EngineState, "text" | "dot" | "pulse">): string {
  return dotHTML(s.dot, { pulse: s.pulse }) + esc(s.text);
}

const usersMenuId = (p: LLMProfile) => `eng-users-${p.id}`;
const moreMenuId = (p: LLMProfile) => `eng-more-${p.id}`;

function profileRow(p: LLMProfile, v: EnginesView, several: boolean): ListRowOptions {
  const trouble = profileTrouble(p, v);
  const users = profileUsers(p, v).length;
  const runs = `<span class="eng-line">${esc(runsWith(p, v))}</span>`;
  const note = trouble ? `<span class="eng-line text-${trouble.tone}">${trouble.html}</span>` : "";
  return {
    flush: true,
    wrap: "all",
    title: p.name,
    titleAction: true,
    titleAttrs: { "data-eng": "edit", "data-id": p.id },
    badgesHTML: p.is_default && several ? badgeHTML(t("settings.llm.engine.default_badge")) : "",
    metaHTML: runs + note,
    aside: users ? undefined : t("settings.llm.engine.no_agents"),
    actionsHTML:
      (users
        ? buttonHTML({
            label: t("settings.llm.engine.agents", { count: users }),
            size: "sm",
            variant: "ghost",
            attrs: { "data-menu": usersMenuId(p) },
          })
        : "") +
      buttonHTML({
        icon: "more",
        iconOnly: true,
        size: "lg",
        variant: "ghost",
        label: t("settings.llm.engine.more", { name: p.name }),
        attrs: { "data-menu": moreMenuId(p) },
      }),
  };
}

function profilesHTML(e: EngineInfo, v: EnginesView): string {
  const mine = profilesOf(v, e.name);
  if (!mine.length) return `<p class="field-help">${esc(t("settings.llm.engine.empty"))}</p>`;
  return (
    listRowsHTML(mine.map((p) => profileRow(p, v, mine.length > 1))) +
    buttonHTML({
      label: t("settings.llm.engine.add"),
      icon: "plus",
      size: "sm",
      variant: "ghost",
      cls: "eng-add",
      attrs: { "data-eng": "add", "data-engine": e.name },
    })
  );
}

function versionSectionHTML(e: EngineInfo, v: EnginesView): string {
  const version = v.versions?.engines.find((x) => x.engine === e.name);
  const body =
    v.versions && version
      ? versionLinesHTML(version, v.versions)
      : v.versionsProblem
        ? `<p class="field-help text-danger">${esc(v.versionsProblem)}</p>`
        : "";
  return body ? foldSectionHTML({ title: t("settings.engine_version.title"), bodyHTML: body }) : "";
}

function accountSectionHTML(engine: string, v: EnginesView, main: boolean): string {
  const login = v.logins.find((l) => l.engine === engine);
  const body = login
    ? loginLineHTML(login, v.canLogin)
    : main && v.loginsProblem
      ? `<p class="field-help text-danger">${esc(v.loginsProblem)}</p>`
      : "";
  return body ? foldSectionHTML({ title: t("settings.engine_login.title"), bodyHTML: body }) : "";
}

function engineMetaHTML(e: EngineInfo, v: EnginesView): string | undefined {
  const def = profilesOf(v, e.name).find((p) => p.is_default);
  if (def) return `<span class="eng-runs">${esc(runsWith(def, v))}</span>`;
  return e.is_default ? esc(t("settings.llm.engine.main")) : undefined;
}

export function engineFold(e: EngineInfo, v: EnginesView): FoldOptions {
  const hasDefault = profilesOf(v, e.name).some((p) => p.is_default);
  const state = engineState(e, v);
  const urgent = !e.host_fallback && (!!e.is_default || state.tone === "danger");
  return {
    key: engineFoldKey(e.name),
    title: e.label,
    metaHTML: engineMetaHTML(e, v),
    stateHTML: stateHTML(state),
    tone: state.tone,
    actionsHTML: hasDefault
      ? undefined
      : buttonHTML({
          label: t("settings.llm.buttons.configure"),
          size: "sm",
          variant: urgent ? "primary" : "default",
          attrs: { "data-eng": "add", "data-engine": e.name },
        }),
    bodyHTML:
      foldSectionHTML({ title: t("settings.llm.engine.profiles"), bodyHTML: profilesHTML(e, v) }) +
      versionSectionHTML(e, v) +
      accountSectionHTML(e.name, v, !!e.is_default),
  };
}

export function engineListHTML(v: EnginesView): string {
  if (!v.engines.length)
    return `<div class="fold-list">${listRowHTML({ title: t("settings.llm.engine.none") })}</div>`;
  const foot = v.versions
    ? `<p class="field-help eng-foot">${versionFootHTML(v.versions, v.checking)}</p>`
    : "";
  return foldListHTML(v.engines.map((e) => engineFold(e, v))) + foot;
}

function usersMenuHTML(p: LLMProfile, v: EnginesView): string {
  const names = profileUsers(p, v);
  if (!names.length) return "";
  const used = happened(p.last_used_at);
  const label = t("settings.llm.engine.agents", { count: names.length });
  return menuHTML(
    [
      {
        head: label,
        sub: used
          ? t("settings.llm.engine.last_used", { when: relTime(used) })
          : t("settings.llm.engine.never_used"),
      },
      ...names.map((name) => ({ title: name, href: agentLink(name) })),
    ],
    {
      id: usersMenuId(p),
      cls: "eng-users",
      floating: true,
      label: t("settings.llm.engine.agents_of", { name: p.name }),
    },
  );
}

function moreMenuHTML(p: LLMProfile): string {
  const item = (title: string, icon: string, act: string) => ({
    title,
    icon,
    attrs: { "data-eng": act, "data-id": p.id },
  });
  const entries: MenuEntry[] = [item(t("common.buttons.edit"), "edit", "edit")];
  if (canRecheck(p) && !p.runner_id)
    entries.push(item(t("settings.llm.buttons.recheck"), "refresh", "check"));
  if (!p.is_default)
    entries.push(item(t("settings.llm.buttons.make_default"), "check", "make-default"));
  entries.push(
    { sep: true },
    { ...item(t("common.buttons.delete"), "trash", "delete"), danger: true },
  );
  return menuHTML(entries, {
    id: moreMenuId(p),
    floating: true,
    label: t("settings.llm.engine.more", { name: p.name }),
  });
}

export function engineMenusHTML(v: EnginesView): string {
  return v.profiles.map((p) => usersMenuHTML(p, v) + moreMenuHTML(p)).join("");
}

export function memberListHTML(
  v: Pick<EnginesView, "logins" | "canLogin" | "loginsProblem">,
  labelOf: (engine: string) => string,
): string {
  const note = `<p class="field-help eng-foot">${esc(t("settings.llm.engine.admin_only"))}</p>`;
  if (v.loginsProblem)
    return `<p class="field-help text-danger">${esc(v.loginsProblem)}</p>${note}`;
  if (!v.logins.length) return note;
  return (
    foldListHTML(
      v.logins.map((l) => ({
        key: engineFoldKey(l.engine),
        title: labelOf(l.engine),
        bodyHTML: foldSectionHTML({
          title: t("settings.engine_login.title"),
          bodyHTML: loginLineHTML(l, v.canLogin),
        }),
      })),
    ) + note
  );
}

export function engineLoadingHTML(): string {
  const row: ListRowOptions = {
    cls: "eng-skeleton",
    titleHTML: skeletonHTML({ cls: "eng-skeleton-title" }),
    metaHTML: skeletonHTML({ cls: "eng-skeleton-meta" }),
  };
  return (
    `<div class="fold-list" aria-busy="true">${listRowsHTML([row, row, row])}` +
    `<span class="visually-hidden">${esc(t("settings.llm.engine.loading"))}</span></div>`
  );
}

export function engineErrorHTML(reason: string): string {
  return `<div class="fold-list">${listRowHTML({
    title: t("settings.llm.errors.load_failed"),
    meta: reason,
    actionsHTML: buttonHTML({
      label: t("settings.llm.buttons.retry"),
      size: "sm",
      attrs: { "data-eng": "reload" },
    }),
  })}</div>`;
}

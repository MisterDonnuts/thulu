import { t } from "../../../i18n";
import { apiBase } from "../../auth";
import { isRecorded } from "../../evidence-view";
import { listOf } from "../../format";
import { md } from "../../markdown";
import { taskAnchor } from "../../test-cases";
import {
  caseListed,
  errorCode,
  getCasePage,
  listFeatures,
  patchCase,
  runCases,
  type CaseEnvResults,
  type CasePage,
  type Outcome,
  type SelectedRun,
  type StepView,
} from "../../tests-api";
import { type DotTone } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { icoSvg } from "../../ui/icon";
import { bindMenu, menuHTML, type MenuEntry } from "../../ui/menu";
import { metaLineHTML } from "../../ui/meta";
import { noteHTML } from "../../ui/note";
import { pageHeadHTML } from "../../ui/page-head";
import { panelHTML } from "../../ui/panel";
import { openPicker } from "../../ui/picker";
import { tagHTML } from "../../ui/tag";
import { tokenHTML } from "../../ui/token";
import { filterChipsHTML } from "../../ui/toolbar";
import { filmText, reduceFilm, type Film } from "../../tests-new-case/film";
import { LiveView } from "../../tests-new-case/live-view";
import { watchBatch, isLive } from "../batches";
import { openCollectionsMenu } from "../collections-menu";
import type { Mounted, TestsCtx, ViewDef } from "../context";
import { dayShort, durationText, envList, needMissing, whenShort } from "../format";
import { openCaseModal } from "../modals/case-modal";
import { openRecordModal } from "../modals/record-modal";
import { openShot } from "../modals/shot-modal";
import { outcomeIconHTML, outcomeLook, outcomePast, squareOf } from "../outcome";
import { isLibraryKey, routeURL } from "../router";
import { squareButtonsHTML } from "../squares";
import {
  bandHTML,
  bindPlayer,
  playerHTML,
  stepsHTML,
  techHTML,
  type BandInput,
} from "../steps-view";
import { errorText, loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

export const artifactURL = (id: string): string =>
  `${apiBase()}/evidence/artifacts/${encodeURIComponent(id)}`;

const RANK: Record<Outcome, number> = { fail: 4, blocked: 3, flaky: 2, pass: 1, not_run: 0 };

export function worstOutcome(results: CaseEnvResults[]): Outcome | null {
  let worst: Outcome | null = null;
  for (const r of results) {
    const o = r.latest?.outcome;
    if (!o) continue;
    if (worst === null || RANK[o] > RANK[worst]) worst = o;
  }
  return worst;
}

const DOT_OF: Record<string, DotTone> = { ok: "ok", bad: "danger", warn: "warn", none: "empty" };

export interface CaseView {
  projectId: string;
  data: CasePage;
  envId: string;
  canWrite: boolean;
  running: boolean;
  live?: boolean;
  now?: Date;
}

function runBlock(v: CaseView): { disabled: boolean; why?: string } {
  if (!v.canWrite) return { disabled: true, why: t("tests.common.viewer") };
  const env = v.data.results.find((r) => r.environment.id === v.envId)?.environment;
  if (!env) return { disabled: true, why: t("tests.case.no_env") };
  if (v.data.case.state === "archived")
    return { disabled: true, why: t("tests.case.archived_run") };
  if (env.is_production && !v.data.case.safe_for_prod)
    return { disabled: true, why: t("tests.case.not_safe", { env: env.label }) };
  return { disabled: false };
}

export function runButtonHTML(
  v: CaseView,
  o: { primary?: boolean; label?: string; small?: boolean } = {},
): string {
  const b = runBlock(v);
  return buttonHTML({
    label: v.running ? t("tests.common.running") : (o.label ?? t("tests.common.run_now")),
    variant: o.primary === false ? "default" : "primary",
    size: o.small ? "sm" : undefined,
    disabled: b.disabled || v.running,
    title: b.why,
    attrs: { "data-tp-case-run": "" },
  });
}

export function headHTML(v: CaseView): string {
  const c = v.data.case;
  const f = v.data.feature;
  const eyebrow = metaLineHTML([
    { text: c.key, mono: true },
    f?.name,
    f?.critical && {
      html: tagHTML(t("tests.library.critical"), { tone: "danger", inline: true, size: "sm" }),
    },
    c.state === "archived" && {
      html: tagHTML(t("tests.case.archived"), { tone: "muted", inline: true, size: "sm" }),
    },
  ]);
  const viewer = v.canWrite ? undefined : t("tests.common.viewer");
  const actions =
    runButtonHTML(v) +
    buttonHTML({
      label: isRecorded(c) ? t("tests.case.record") : t("tests.case.record_first"),
      disabled: !v.canWrite,
      title: viewer,
      attrs: { "data-tp-case-record": "" },
    }) +
    buttonHTML({
      label: t("tests.case.more"),
      trailingHTML: icoSvg("chevron-down", { size: "sm" }),
      attrs: { "data-tp-case-more": "", "aria-haspopup": "menu" },
    });
  return pageHeadHTML({
    cls: "tp-ch",
    title: c.title,
    aboveHTML: `<div class="tp-ceb">${outcomeIconHTML(worstOutcome(v.data.results))}${eyebrow}</div>`,
    subHTML: caseMetaHTML(v),
    actionsHTML: actions,
  });
}

export function moreEntries(v: CaseView): MenuEntry[] {
  const c = v.data.case;
  const no = !v.canWrite;
  const why = no ? t("tests.common.viewer") : undefined;
  const entries: MenuEntry[] = [
    {
      title: t("tests.case.edit_steps"),
      icon: "edit",
      disabled: no || undefined,
      sub: why,
      attrs: { "data-tp-more": "edit" },
    },
    {
      title: t("tests.case.change_feature"),
      icon: "folder",
      disabled: no || undefined,
      sub: why,
      attrs: { "data-tp-more": "feature" },
    },
  ];
  const takeId = v.data.selected?.take_id ?? "";
  if (c.has_take || takeId) {
    entries.push({
      title: t("tests.case.download_take"),
      icon: "download",
      href: artifactURL(takeId || `${c.key}/take`),
      attrs: { download: "", "data-astro-prefetch": "false" },
    });
  }
  entries.push({ sep: true });
  entries.push(
    c.state === "archived"
      ? {
          title: t("tests.case.unarchive"),
          icon: "refresh",
          disabled: no || undefined,
          sub: why,
          attrs: { "data-tp-more": "unarchive" },
        }
      : {
          title: t("tests.case.archive"),
          icon: "box",
          disabled: no || undefined,
          sub: why,
          attrs: { "data-tp-more": "archive" },
        },
  );
  return entries;
}

export function caseMetaHTML(v: CaseView): string {
  const d = v.data;
  const names = d.collections.map((c) => c.name);
  const token = tokenHTML({
    label: names.length ? listOf(names) : t("tests.case.no_collections"),
    size: "sm",
    disabled: !v.canWrite,
    attrs: { "data-tp-case-cols": "", "aria-label": t("tests.case.collections_label") },
  });
  const account = d.secrets_used.length
    ? `<b class="mono">${esc(d.secrets_used.join(", "))}</b>`
    : `<b>${esc(t("tests.case.no_account"))}</b>`;
  return metaLineHTML(
    [
      d.runs_on.length
        ? {
            html: `${esc(t("tests.case.runs_on"))} <b>${esc(envList(d.runs_on.map((r) => r.environment)))}</b>`,
          }
        : t("tests.case.runs_nowhere"),
      { html: `${esc(t("tests.case.collections"))} ${token}` },
      { html: `${esc(t("tests.case.account"))} ${account}` },
    ],
    { tag: "span", inherit: true },
  );
}

function runTip(o: Outcome, at: string, now?: Date): string {
  return t("tests.case.run_tip", { when: whenShort(at, now), result: outcomePast(o) });
}

export function resultBarHTML(v: CaseView): string {
  const results = v.data.results;
  let envs: string;
  if (results.length > 1) {
    envs = filterChipsHTML(
      results.map((r) => ({
        value: r.environment.id,
        label: r.environment.label,
        dot: r.latest ? DOT_OF[squareOf(r.latest.outcome)] : "empty",
        title: r.latest ? outcomeLook(r.latest.outcome).label : outcomeLook(null).label,
      })),
      v.envId,
      { size: "md", attr: "tp-env", label: t("tests.case.envs_label") },
    );
  } else if (results.length === 1) {
    const env = results[0].environment.label;
    envs = noteHTML({
      text: v.data.runs_on.length
        ? t("tests.case.only_env", { env })
        : t("tests.case.only_ran", { env }),
    });
  } else envs = noteHTML({ text: t("tests.case.runs_nowhere") });
  const here = results.find((r) => r.environment.id === v.envId);
  const selected = v.data.selected?.run.id ?? "";
  const squares = here?.history.length
    ? `<div class="tp-hist">${noteHTML({ text: t("tests.common.last_runs"), tag: "span" })}` +
      squareButtonsHTML(
        here.history.map((h) => ({
          kind: squareOf(h.outcome),
          tip: runTip(h.outcome, h.at, v.now),
          id: h.run_id,
        })),
        selected,
      ) +
      `</div>`
    : "";
  return `<div class="tp-cres">${envs}${squares}</div>`;
}

const CAUSE_KEYS: Record<string, () => string> = {
  app_unavailable: () => t("tests.case.cause.app_unavailable"),
  not_applicable: () => t("tests.case.cause.not_applicable"),
  browser_image: () => t("tests.case.cause.browser_image"),
  runner_start: () => t("tests.case.cause.runner_start"),
  runner_exit: () => t("tests.case.cause.runner_exit"),
  deadline: () => t("tests.case.cause.deadline"),
  daemon_restarted: () => t("tests.case.cause.daemon_restarted"),
  runner_lost: () => t("tests.case.cause.runner_lost"),
};

export function causeText(cause: string | undefined): string {
  const key = cause ?? "";
  return Object.hasOwn(CAUSE_KEYS, key) ? CAUSE_KEYS[key]() : t("tests.case.cause.other");
}

function triggerWord(s: SelectedRun): string {
  if (s.batch.collection_name) return s.batch.collection_name;
  switch (s.batch.trigger) {
    case "schedule":
      return t("tests.case.trigger.schedule");
    case "deploy":
      return t("tests.case.trigger.deploy");
    case "recording":
      return t("tests.case.trigger.recording");
    case "agent":
      return t("tests.case.trigger.agent");
    case "candidate":
      return t("tests.case.trigger.candidate");
    case "library":
      return t("tests.case.trigger.library");
    case "api":
    case "manual":
    default:
      return t("tests.case.trigger.manual");
  }
}

function checksPart(s: SelectedRun): string {
  const checks = s.steps.flatMap((x) => x.checks).filter((c) => c.pass !== null);
  if (!checks.length) return "";
  return t("tests.case.checks_ratio", {
    passed: checks.filter((c) => c.pass).length,
    total: checks.length,
  });
}

export function passesBefore(history: CaseEnvResults["history"], runId: string): number {
  const at = history.findIndex((h) => h.run_id === runId);
  const before = at < 0 ? history : history.slice(0, at);
  let n = 0;
  for (let i = before.length - 1; i >= 0 && before[i].outcome === "pass"; i--) n++;
  return n;
}

function firstFailedStep(s: SelectedRun): { step: number; check: number } | undefined {
  for (let i = 0; i < s.steps.length; i++) {
    const j = s.steps[i].checks.findIndex((c) => c.pass === false);
    if (j >= 0) return { step: i, check: j };
    if (s.steps[i].error) return { step: i, check: -1 };
  }
  return undefined;
}

function para(text: string): string {
  return `<p>${esc(text)}</p>`;
}

export function bandFor(v: CaseView): BandInput {
  const s = v.data.selected;
  const env = v.data.results.find((r) => r.environment.id === v.envId);
  const envLabel = env?.environment.label ?? "";
  if (!s && env?.environment.is_production && !v.data.case.safe_for_prod) {
    return {
      tone: "muted",
      icon: "minus",
      title: t("tests.case.band.unsafe_title", { env: envLabel }),
      meta: "",
      bodyHTML: para(t("tests.case.not_safe", { env: envLabel })),
    };
  }
  if (!s) {
    return {
      tone: "muted",
      icon: "minus",
      title: t("tests.case.band.never_title"),
      meta: "",
      metaParts: [envLabel],
      bodyHTML: para(
        v.data.case.has_take ? t("tests.case.band.never_body") : t("tests.case.band.no_take_body"),
      ),
      actionsHTML: runButtonHTML(v, { small: true }),
    };
  }
  const b = s.band;
  const run = s.run;
  const at = run.finished_at ?? run.created_at;
  const duration = durationText(run.duration_ms);
  const source = triggerWord(s);
  if (b.outcome === "flaky") {
    return {
      tone: "warn",
      icon: "~",
      title: t("tests.case.band.flaky_title", { when: whenShort(b.since || at, v.now) }),
      meta: "",
      metaParts: [envLabel, source, duration],
      bodyHTML: para(t("tests.case.band.flaky_body")),
    };
  }
  switch (b.code) {
    case "passed":
      return {
        tone: "ok",
        icon: "check",
        title: t("tests.case.band.passed_title", { when: whenShort(at, v.now) }),
        meta: "",
        metaParts: [envLabel, source, checksPart(s)],
      };
    case "check_failed":
    case "step_failed": {
      const title = s.batch.collection_name
        ? t("tests.case.band.failed_in", {
            when: whenShort(at, v.now),
            name: s.batch.collection_name,
          })
        : t("tests.case.band.failed_title", { when: whenShort(at, v.now) });
      const story: string[] = [];
      const passes = env ? passesBefore(env.history, run.id) : 0;
      if (b.last_pass) {
        story.push(
          passes > 0
            ? t("tests.case.band.passed_before", { count: passes })
            : t("tests.case.band.last_passed", { when: whenShort(b.last_pass.at, v.now) }),
        );
        const deploys = b.changed_since_pass;
        if (deploys.length) {
          const last = deploys[deploys.length - 1];
          story.push(
            t("tests.case.band.deploys_between", {
              count: deploys.length,
              when: whenShort(b.last_pass.at, v.now),
              ref: last.trigger_ref,
            }),
          );
        } else
          story.push(
            t("tests.case.band.no_deploy_between", { when: whenShort(b.last_pass.at, v.now) }),
          );
      } else story.push(t("tests.case.band.never_passed", { env: envLabel }));
      if (b.task_opened)
        story.push(t("tests.case.band.task_opened", { key: b.task_opened.task_key }));
      const step = (b.args.step ?? firstFailedStep(s)?.step ?? 0) + 1;
      const what =
        b.code === "check_failed" && b.args.check
          ? t("tests.case.band.check_failed", { n: step, check: b.args.check })
          : t("tests.case.band.step_failed", { n: step });
      const actions: string[] = [];
      if (b.task_opened)
        actions.push(
          buttonHTML({
            label: t("tests.case.band.see_task", { key: b.task_opened.task_key }),
            variant: "primary",
            size: "sm",
            href: taskAnchor(b.task_opened.task_id, b.task_opened.board_id, b.task_opened.task_key),
          }),
        );
      const deployURL = b.changed_since_pass[b.changed_since_pass.length - 1]?.url;
      actions.push(
        deployURL
          ? buttonHTML({
              label: t("tests.case.band.see_deploy"),
              size: "sm",
              href: deployURL,
              attrs: { target: "_blank", rel: "noopener" },
            })
          : buttonHTML({
              label: t("tests.summary.failing.see_runs"),
              size: "sm",
              href: routeURL({
                project: v.projectId,
                tab: "runs",
                params: { environment_id: v.envId },
              }),
            }),
      );
      return {
        tone: "danger",
        icon: "x",
        title,
        meta: "",
        metaParts: [envLabel, duration, checksPart(s)],
        bodyHTML: para(story.join(" ")) + para(what),
        actionsHTML: actions.join(""),
      };
    }
    case "blocked": {
      const need = needMissing(b.args.need_kind ?? "", b.args.need_label ?? "");
      const when = whenShort(b.since || at, v.now);
      const why = (run.failures?.[0]?.error ?? "") || run.error;
      return {
        tone: "warn",
        icon: "alert",
        title: need
          ? t("tests.case.band.blocked_need", { when, need })
          : t("tests.case.band.blocked_title", { when }),
        meta: "",
        metaParts: [envLabel, source],
        bodyHTML: why ? para(why) : "",
        actionsHTML: buttonHTML({
          label: t("tests.case.band.load_credentials"),
          variant: "primary",
          size: "sm",
          href: "/credentials/",
        }),
      };
    }
    case "app_unavailable":
    case "runner_failed":
    default: {
      const stopStep = run.failures?.[0]?.step;
      const body: string[] = [];
      if (run.error) body.push(para(run.error));
      body.push(
        para(
          stopStep !== undefined
            ? t("tests.case.band.not_run_step", { n: stopStep + 1 })
            : t("tests.case.band.not_run_body"),
        ),
      );
      return {
        tone: "muted",
        icon: "minus",
        title: t("tests.case.band.not_run_title", {
          day: dayShort(at, v.now),
          cause: causeText((b.args.cause ?? "") || run.outcome_cause),
        }),
        meta: "",
        metaParts: [envLabel, source, duration],
        bodyHTML: body.join(""),
        actionsHTML:
          buttonHTML({
            label: t("tests.case.band.see_env"),
            variant: "primary",
            size: "sm",
            href: routeURL({ project: v.projectId, tab: "envs", params: { env: v.envId } }),
          }) +
          runButtonHTML(v, { primary: false, small: true, label: t("tests.case.band.run_again") }),
      };
    }
  }
}

function stepsOf(d: CasePage): StepView[] {
  return d.selected?.steps ?? d.steps ?? [];
}

export function stepsPanelHTML(v: CaseView, current: number): string {
  const s = v.data.selected;
  const steps = stepsOf(v.data);
  const checks = steps.reduce((n, x) => n + x.checks.length, 0);
  const failed = s ? firstFailedStep(s) : undefined;
  const stopAt = s?.steps.findIndex((x) => !x.ran);
  const list = steps.length
    ? stepsHTML(steps, {
        current,
        failed: failed && failed.check >= 0 ? failed : undefined,
        stopAt: stopAt !== undefined && stopAt > 0 ? stopAt - 1 : undefined,
        showTimes: Boolean(s?.video_id),
        shotURL: artifactURL,
        noVerdicts: !s,
      })
    : emptyStateHTML({ size: "inline", body: t("tests.case.no_steps") });
  return panelHTML({
    title: t("tests.case.steps"),
    statusHTML: metaLineHTML([
      t("tests.case.steps_count", { count: steps.length }),
      t("tests.case.checks_count", { count: checks }),
    ]),
    bodyHTML: list,
    cls: "tp-panel",
  });
}

function playerPanelHTML(bodyHTML: string): string {
  return `<aside class="tp-cplayer">${panelHTML({ tag: "div", bodyHTML, pad: "md", bodyCls: "panel-stack" })}</aside>`;
}

export function bodyHTML(v: CaseView, current: number): string {
  const s = v.data.selected;
  const steps = stepsOf(v.data);
  const player = v.live
    ? playerPanelHTML(
        noteHTML({
          text: t("tests.new.bar.replay_starting"),
          tone: "neutral",
          attrs: { role: "status", "data-tp-live-step": "" },
        }) + `<div data-tp-live></div>`,
      )
    : s?.video_id
      ? playerPanelHTML(
          playerHTML({
            videoURL: artifactURL(s.video_id),
            posterURL: s.poster_id ? artifactURL(s.poster_id) : undefined,
            steps,
            current,
            failedSteps: steps
              .map((x, i) => (x.error || x.checks.some((c) => c.pass === false) ? i : -1))
              .filter((i) => i >= 0),
            stopAt: (() => {
              const i = steps.findIndex((x) => !x.ran);
              return i > 0 ? i - 1 : undefined;
            })(),
            label: t("tests.case.video_label", { key: v.data.case.key }),
            title: [v.data.case.key, v.data.case.title].filter(Boolean).join(" · "),
          }),
        )
      : "";
  return `<div class="tp-cbody${player ? "" : " tp-cbody-solo"}">${player}${stepsPanelHTML(v, current)}</div>`;
}

export function originHTML(v: CaseView): string {
  const c = v.data.case;
  const o = v.data.origin;
  const day = dayShort(c.take_updated_at ?? "", v.now);
  return metaLineHTML(
    [
      o && {
        html: `${esc(t("tests.case.origin.born"))} <a href="${esc(taskAnchor(o.task_id, o.board_id, o.test_case_key || "tests"))}">${esc(o.task_key)}</a>${o.test_case_key ? ` (${esc(o.test_case_key)})` : ""}`,
      },
      o?.approved_at && t("tests.case.origin.approved", { day: dayShort(o.approved_at, v.now) }),
      c.has_take &&
        c.take_updated_at &&
        (c.take_source === "agent"
          ? t("tests.case.origin.by_agent", { day })
          : t("tests.case.origin.by_hand", { day })),
    ],
    { cls: "tp-origin" },
  );
}

export function techSectionHTML(v: CaseView): string {
  const s = v.data.selected;
  if (!s) return "";
  const shots = [
    ...new Set([...(s.run.shot_ids ?? []), ...s.steps.flatMap((x) => x.shot_artifact_ids)]),
  ];
  return techHTML({
    findings: s.findings,
    steps: s.steps,
    shots,
    reportMD: s.report_md || (s.run.report_md ?? ""),
    takeURL: s.take_id ? artifactURL(s.take_id) : "",
    md: (src) => md(src),
    shotURL: artifactURL,
  });
}

export function casePageHTML(v: CaseView, current: number): string {
  return (
    headHTML(v) +
    panelHTML({
      pad: "md",
      bodyCls: "panel-stack",
      bodyHTML: resultBarHTML(v) + bandHTML(bandFor(v)),
    }) +
    bodyHTML(v, current) +
    techSectionHTML(v) +
    originHTML(v)
  );
}

export function caseHome(page: CasePage, routeProject: string): string | null {
  const home = page.case.project_id || "none";
  return home === routeProject ? null : home;
}

export function notFoundHTML(projectId: string, ref: string): string {
  return emptyStateHTML({
    size: "block",
    title: t("tests.case.not_found", { key: ref }),
    actionHTML: buttonHTML({
      label: t("tests.case.back_library"),
      href: routeURL({ project: projectId, tab: "library" }),
    }),
  });
}

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  const ref = ctx.route.caseRef;
  let data: CasePage | null = null;
  let envId = "";
  let runId = ctx.route.runId;
  let stale = false;
  let running = false;
  let liveBatch = "";
  let live: LiveView | null = null;
  let film: Film | null = null;
  let seq = 0;
  let current = 0;
  let paintCtl: AbortController | null = null;

  ctx.signal.addEventListener("abort", () => live?.destroy(), { once: true });
  host.innerHTML = loadingHTML("case");

  const view = (): CaseView | null =>
    data
      ? {
          projectId: ctx.projectId,
          data,
          envId,
          canWrite: ctx.canWrite,
          running,
          live: liveBatch !== "",
        }
      : null;

  const firstCurrent = (d: CasePage): number => {
    const s = d.selected;
    if (!s) return 0;
    const f = firstFailedStep(s);
    return f ? f.step : 0;
  };

  function paint(): void {
    const v = view();
    if (!v) return;
    paintCtl?.abort();
    paintCtl = new AbortController();
    const signal = AbortSignal.any([ctx.signal, paintCtl.signal]);
    const wide = host.querySelector(".tp-cbody-wide") !== null;
    host.innerHTML =
      (stale ? staleHTML() : "") + `<article class="tp-case">${casePageHTML(v, current)}</article>`;
    const body = host.querySelector<HTMLElement>(".tp-cbody");
    if (wide && !body?.classList.contains("tp-cbody-solo")) body?.classList.add("tp-cbody-wide");
    paintLive();
    if (body && !liveBatch) {
      bindPlayer(body, stepsOf(v.data), signal, (i) => {
        current = i;
      });
    }
  }

  function paintLive(): void {
    live?.destroy();
    live = null;
    const box = host.querySelector<HTMLElement>("[data-tp-live]");
    if (!liveBatch || !box) return;
    const name = () => {
      const el = host.querySelector("[data-tp-live-step]");
      if (el && film) el.textContent = filmText(t("tests.new.bar.replaying"), film);
    };
    name();
    box.addEventListener(
      "load",
      (e) => {
        const shot = e.target as HTMLImageElement;
        if (shot.naturalWidth)
          box
            .closest(".tp-cbody")
            ?.classList.toggle("tp-cbody-wide", shot.naturalWidth >= shot.naturalHeight);
      },
      { capture: true },
    );
    live = new LiveView(box, "", {
      onEvent: (event, value) => {
        film = reduceFilm(film, event, value);
        name();
      },
    });
    live.openReplay(liveBatch);
  }

  async function load(o: { keepEnv?: boolean } = {}): Promise<void> {
    const mine = ++seq;
    try {
      if (!data && isLibraryKey(ref) && !(await caseListed(ref))) {
        if (mine !== seq || ctx.signal.aborted) return;
        host.innerHTML = notFoundHTML(ctx.projectId, ref);
        return;
      }
      const res = await getCasePage(
        ref,
        o.keepEnv && envId ? envId : undefined,
        runId || undefined,
      );
      if (mine !== seq || ctx.signal.aborted) return;
      const home = caseHome(res, ctx.projectId);
      if (home !== null) {
        ctx.go({ project: home, view: "case", caseRef: ref, runId }, { replace: true });
        return;
      }
      data = res;
      stale = false;
      envId =
        (res.selected?.environment_id ?? "") ||
        (o.keepEnv ? envId : "") ||
        (res.results.at(0)?.environment.id ?? "");
      current = firstCurrent(res);
      main()?.dispatchEvent(new CustomEvent("tp:view-label", { detail: res.case.key }));
      paint();
    } catch (err) {
      if (mine !== seq || ctx.signal.aborted) return;
      if (errorCode(err) === "not_found" || (err as { status?: number }).status === 404) {
        data = null;
        host.innerHTML = notFoundHTML(ctx.projectId, ref);
        return;
      }
      if (data) {
        stale = true;
        paint();
      } else host.innerHTML = loadErrorHTML(err, "data-tp-retry-case");
    }
  }

  const main = () => document.getElementById("tp-main");

  function pickRun(id: string): void {
    ctx.go({ view: "case", caseRef: ref, runId: id }, { replace: true });
  }

  async function runNow(): Promise<void> {
    if (!data || running) return;
    const env = data.results.find((r) => r.environment.id === envId)?.environment;
    if (!env) return;
    running = true;
    paint();
    try {
      const batch = await runCases(env.id, [data.case.id]);
      if (ctx.signal.aborted) return;
      liveBatch = batch.id;
      film = null;
      paint();
      watchBatch(batch.id, ctx.signal, (b) => {
        if (isLive(b)) return;
        running = false;
        liveBatch = "";
        live?.destroy();
        live = null;
        runId = "";
        ctx.go({ view: "case", caseRef: ref, runId: "" }, { replace: true });
        void load({ keepEnv: true });
      });
    } catch (err) {
      running = false;
      paint();
      ctx.toast(errorText(err), "err");
    }
  }

  async function changeFeature(anchor: HTMLElement): Promise<void> {
    if (!data) return;
    const c = data.case;
    let features;
    try {
      features = (await listFeatures(c.project_id || ctx.projectId)).features;
    } catch (err) {
      ctx.toast(errorText(err), "err");
      return;
    }
    const save = async (patch: { feature_id?: string; new_feature_name?: string }) => {
      try {
        await patchCase(c.key, patch);
        void load({ keepEnv: true });
      } catch (err) {
        ctx.toast(errorText(err), "err");
      }
    };
    openPicker(anchor, {
      label: t("tests.case.change_feature"),
      items: features.map((f) => ({ value: f.id, label: f.name, selected: f.id === c.feature_id })),
      onSelect: (item) => void save({ feature_id: item.value }),
      createLabel: (q) => (q.trim() ? t("tests.case.new_feature", { name: q.trim() }) : null),
      onCreate: (q) => void save({ new_feature_name: q.trim() }),
    });
  }

  async function setState(state: "archived" | "library"): Promise<void> {
    if (!data) return;
    const key = data.case.key;
    const back = state === "archived" ? "library" : "archived";
    try {
      await patchCase(key, { state });
      void load({ keepEnv: true });
      ctx.undoToast(
        state === "archived"
          ? t("tests.case.archived_toast", { key })
          : t("tests.case.unarchived_toast", { key }),
        async () => {
          await patchCase(key, { state: back });
          void load({ keepEnv: true });
        },
      );
    } catch (err) {
      ctx.toast(errorText(err), "err");
    }
  }

  function openMore(btn: HTMLElement): void {
    const v = view();
    if (!v || btn.nextElementSibling?.classList.contains("menu")) return;
    const id = "tp-case-more-menu";
    btn.insertAdjacentHTML(
      "afterend",
      menuHTML(moreEntries(v), { id, label: t("tests.case.more"), floating: true }),
    );
    const menu = document.getElementById(id);
    if (!menu) return;
    bindMenu(menu, btn, {
      signal: ctx.signal,
      onSelect: (item) => {
        const act = item.dataset.tpMore;
        if (!data) return;
        if (act === "edit")
          openCaseModal(data.case, {
            onSaved: () => void load({ keepEnv: true }),
            toast: ctx.toast,
          });
        else if (act === "feature") void changeFeature(btn);
        else if (act === "archive") void setState("archived");
        else if (act === "unarchive") void setState("library");
      },
    }).open();
  }

  host.addEventListener(
    "click",
    (e) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-tp-retry-case]")) {
        host.innerHTML = loadingHTML("case");
        void load();
        return;
      }
      const envChip = el.closest<HTMLElement>("[data-tp-env]");
      if (envChip) {
        const id = envChip.dataset.tpEnv ?? "";
        if (id === envId) return;
        envId = id;
        runId = "";
        if (ctx.route.runId) ctx.go({ view: "case", caseRef: ref, runId: "" }, { replace: true });
        void load({ keepEnv: true });
        return;
      }
      const sq = el.closest<HTMLElement>("[data-tp-run]");
      if (sq) {
        const id = sq.dataset.tpRun ?? "";
        if (id && id !== data?.selected?.run.id) pickRun(id);
        return;
      }
      if (el.closest("[data-tp-case-run]")) {
        void runNow();
        return;
      }
      if (el.closest("[data-tp-case-record]") && data) {
        openRecordModal(data.case, ctx);
        return;
      }
      const more = el.closest<HTMLElement>("[data-tp-case-more]");
      if (more) {
        openMore(more);
        return;
      }
      const cols = el.closest<HTMLElement>("[data-tp-case-cols]");
      if (cols && data) {
        openCollectionsMenu(cols, [data.case.id], ctx, {
          keys: { [data.case.id]: data.case.key },
          onDone: () => void load({ keepEnv: true }),
        });
        return;
      }
      const shot = el.closest<HTMLElement>("[data-tp-shot]");
      if (shot && data?.selected) {
        const s = data.selected;
        const ids = [
          ...new Set([...(s.run.shot_ids ?? []), ...s.steps.flatMap((x) => x.shot_artifact_ids)]),
        ];
        const at = Math.max(0, ids.indexOf(shot.dataset.tpShot ?? ""));
        openShot(ids.map(artifactURL), at);
      }
    },
    { signal: ctx.signal },
  );

  ctx.collections.onChange(() => void load({ keepEnv: true }), ctx.signal);
  void load();

  return {
    destroy() {
      paintCtl?.abort();
    },
    onRoute(r) {
      if (r.runId === runId && data) return;
      runId = r.runId;
      void load({ keepEnv: true });
    },
    refresh: () => void load({ keepEnv: true }),
  };
}

export const view: ViewDef = { id: "case", wide: false, mount };

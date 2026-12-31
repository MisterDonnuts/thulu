import { t } from "../../../i18n";
import type { Notice, ProjectEntry, ProjectsResponse } from "../../tests-api";
import { badgeHTML, type BadgeTone } from "../../ui/badge";
import { cardHTML } from "../../ui/card";
import { emptyStateHTML } from "../../ui/empty";
import { noteHTML } from "../../ui/note";
import { statTileHTML } from "../../ui/stat";
import type { Mounted, TestsCtx } from "../context";
import { routeURL } from "../router";

interface Attn {
  label: string;
  tone: BadgeTone;
}

const num = (v: string | number | undefined): number => Number(v ?? 0) || 0;
const str = (v: string | number | undefined): string => (v === undefined ? "" : String(v));

export function attentionOf(n: Notice, hasLibrary: boolean): Attn | null {
  const a = n.args;
  switch (n.kind) {
    case "case_failing":
      return {
        label: t("tests.projects.attn.case_failing", { key: str(a.key), env: str(a.env) }),
        tone: "danger",
      };
    case "candidates":
      return hasLibrary
        ? { label: t("tests.projects.attn.to_review", { count: num(a.count) }), tone: "accent" }
        : { label: t("tests.projects.attn.candidates", { count: num(a.count) }), tone: "accent" };
    case "flaky":
      return { label: t("tests.projects.attn.flaky", { count: num(a.count) }), tone: "warn" };
    case "closed_untested":
      return {
        label: t("tests.projects.attn.closed_untested", { count: num(a.count) }),
        tone: "warn",
      };
    case "critical_feature_without_cases":
    case "task_closed_untested":
    case "candidates_pending":
    default:
      return null;
  }
}

export function healthHTML(p: ProjectEntry): string {
  if (p.library_cases > 0) {
    const all = p.library_passing >= p.library_cases;
    return badgeHTML(
      t("tests.projects.passing", { passed: p.library_passing, total: p.library_cases }),
      all ? "ok" : "warn",
      { shape: "pill" },
    );
  }
  return badgeHTML(t("tests.projects.no_library"), "neutral", { shape: "pill" });
}

const statHTML = (value: string, label: string): string =>
  statTileHTML({ label, value, size: "sm" });

export function projectCardHTML(p: ProjectEntry): string {
  const attn = p.attention
    .map((n) => attentionOf(n, p.library_cases > 0))
    .filter((x): x is Attn => x !== null)
    .map((x) => badgeHTML(x.label, x.tone, { shape: "pill" }))
    .join("");
  const body =
    noteHTML({ text: t("tests.shell.tasks_with_tests", { count: p.tasks_with_tests }) }) +
    `<div class="tp-pc-stats">` +
    statHTML(String(p.library_cases), t("tests.projects.stat.library")) +
    statHTML(
      t("tests.projects.stat.ratio", { part: p.task_cases_with_video, whole: p.task_cases }),
      t("tests.projects.stat.with_video"),
    ) +
    statHTML(
      String(p.blocked_runs),
      p.blocked_runs === 1
        ? t("tests.projects.stat.blocked_one")
        : t("tests.projects.stat.blocked"),
    ) +
    `</div>` +
    (attn ? `<div class="tp-pc-attn">${attn}</div>` : "");
  return cardHTML({
    href: routeURL({ project: p.id }),
    title: p.name,
    heading: "h2",
    headHTML: healthHTML(p),
    bodyHTML: body,
    tag: "div",
    attrs: { role: "listitem" },
  });
}

export function noProjectCardHTML(u: ProjectsResponse["unassigned"]): string {
  const body =
    `<div class="tp-pc-stats tp-pc-stats-2">` +
    statHTML(String(u.library_cases), t("tests.projects.stat.library")) +
    statHTML(
      String(u.collections),
      u.collections === 1
        ? t("tests.projects.stat.collections_one")
        : t("tests.projects.stat.collections"),
    ) +
    `</div>`;
  return cardHTML({
    href: routeURL({ project: "none" }),
    title: t("tests.shell.no_project"),
    heading: "h2",
    bodyHTML: noteHTML({ text: t("tests.projects.no_project_line") }) + body,
    tag: "div",
    attrs: { role: "listitem" },
  });
}

export function projectsHTML(res: ProjectsResponse): string {
  const extra =
    res.unassigned.library_cases > 0 || res.unassigned.collections > 0
      ? noProjectCardHTML(res.unassigned)
      : "";
  if (!res.projects.length && !extra) {
    return emptyStateHTML({
      size: "block",
      icon: "tt-checklist",
      title: t("tests.projects.empty.title"),
      body: t("tests.projects.empty.body"),
      action: { label: t("tests.projects.empty.action"), href: "/tasks/" },
    });
  }
  return `<div class="tp-pgrid" role="list">${res.projects.map(projectCardHTML).join("")}${extra}</div>`;
}

export function mountProjects(
  host: HTMLElement,
  ctx: TestsCtx,
  data: () => ProjectsResponse | null,
): Mounted & { refreshProjects(): void } {
  void ctx;
  const paint = () => {
    const res = data();
    if (!res) return;
    const html = projectsHTML(res);
    if (host.dataset.sig === html) return;
    host.innerHTML = html;
    host.dataset.sig = html;
  };
  paint();
  return {
    destroy() {
      delete host.dataset.sig;
    },
    refreshProjects: paint,
  };
}

import { t } from "../i18n";
import { safeUrl } from "./safe-url";
import { runAgoLabel } from "./test-cases";
import { fmtDate } from "./time";
import {
  badgeHTML,
  calloutHTML,
  esc,
  factsHTML,
  icoSvg,
  listRowHTML,
  rowGroupBoxedHTML,
  sectionHeadHTML,
  skeletonHTML,
  type BadgeTone,
  type GlyphTone,
  type RowGroupEdge,
  buttonHTML,
  glyphHTML,
  noteHTML,
  cellCodeHTML,
  NEW_TAB,
} from "./ui";

export type PRState = "open" | "draft" | "merged" | "closed";
export type CIState = "none" | "running" | "passed" | "failed";
export type ReviewState = "none" | "pending" | "approved" | "changes_requested";
export type Mergeable = "ready" | "blocked" | "behind" | "conflicts" | "unknown";

export interface PRCI {
  source: string;
  total: number;
  passed: number;
  failed: number;
  running: number;
  state: CIState;
}

export type RequiredState = "none" | "passed" | "pending" | "failing" | "unknown";

export interface RequiredChecks {
  state: RequiredState;
  required?: string[];
  failing?: string[];
  pending?: string[];
  missing?: string[];
  behind?: boolean;
}

export interface PullRequestStatus {
  project_id: string;
  project_name: string;
  url: string;
  number?: number;
  title?: string;
  state?: PRState;
  head?: string;
  base?: string;
  ci?: PRCI;
  required_checks?: RequiredChecks;
  review?: ReviewState;
  mergeable?: Mergeable;
  changed_files?: number;
  additions?: number;
  deletions?: number;
  commits?: number;
  updated_at?: string;
  error?: string;
  error_message?: string;
}

export interface PRLink {
  project_id: string;
  project_name: string;
  url: string;
}

export interface PRSectionInput {
  links: PRLink[];
  rows?: PullRequestStatus[];
  failed: boolean;
}

export interface PRSectionDeps {
  openKeys: ReadonlySet<string>;
}

export const PR_NO_CREDENTIAL = "api.pull_requests.errors.no_credential";

export const PR_POLL_ACTIVE_MS = 20_000;
export const PR_POLL_IDLE_MS = 60_000;

export function prIsActive(pr: PullRequestStatus): boolean {
  if (pr.error || pr.state === "merged" || pr.state === "closed") return false;
  return pr.ci?.state === "running" || pr.review === "pending";
}

export function prPollDelay(rows?: PullRequestStatus[]): number {
  return rows?.some(prIsActive) ? PR_POLL_ACTIVE_MS : PR_POLL_IDLE_MS;
}

export function prMergeReady(pr: PullRequestStatus): boolean {
  return (
    pr.state === "open" &&
    pr.mergeable === "ready" &&
    pr.review === "approved" &&
    (pr.ci?.state === "passed" || pr.ci?.state === "none") &&
    !requiredChecksHold(pr.required_checks)
  );
}

export function requiredChecksHold(r?: RequiredChecks): boolean {
  if (!r) return false;
  return r.state === "pending" || r.state === "failing" || r.state === "unknown" || !!r.behind;
}

export function requiredChecksText(r: RequiredChecks): string {
  if (r.state === "unknown") return t("lib.pr_section.required.unknown");
  const missing = new Set(r.missing ?? []);
  const running = (r.pending ?? []).filter((c) => !missing.has(c));
  const parts: string[] = [];
  if (r.failing?.length)
    parts.push(t("lib.pr_section.required.failing", { checks: r.failing.join(", ") }));
  if (running.length)
    parts.push(t("lib.pr_section.required.running", { checks: running.join(", ") }));
  if (missing.size)
    parts.push(t("lib.pr_section.required.missing", { checks: [...missing].join(", ") }));
  if (r.behind) parts.push(t("lib.pr_section.required.behind"));
  if (!parts.length && r.state === "passed")
    return t("lib.pr_section.required.passed", { count: r.required?.length ?? 0 });
  return parts.join("; ");
}

export function requiredChecksBlock(r?: RequiredChecks): boolean {
  if (!r || !requiredChecksHold(r)) return false;
  return r.state !== "pending" || !!r.behind || !!r.failing?.length;
}

function holdLines(rows: PullRequestStatus[]): string {
  return rows
    .map((pr) =>
      t("lib.pr_section.required.pr", {
        number: pr.number ?? "",
        reason: requiredChecksText(pr.required_checks ?? { state: "none" }),
      }),
    )
    .join(" · ");
}

function holdingRows(rows?: PullRequestStatus[]): PullRequestStatus[] {
  return (rows ?? []).filter((pr) => !pr.error && requiredChecksHold(pr.required_checks));
}

export function checksHoldText(rows?: PullRequestStatus[]): string {
  const holding = holdingRows(rows);
  if (!holding.some((pr) => requiredChecksBlock(pr.required_checks))) return "";
  return holdLines(holding);
}

export function checksWaitText(rows?: PullRequestStatus[]): string {
  const holding = holdingRows(rows);
  if (holding.some((pr) => requiredChecksBlock(pr.required_checks))) return "";
  return holdLines(holding);
}

export type PRTone =
  "ready" | "failed" | "running" | "merged" | "error" | "closed" | "draft" | "open";

export function prTone(pr: PullRequestStatus): PRTone {
  if (pr.error) return "error";
  if (pr.state === "merged") return "merged";
  if (pr.state === "closed") return "closed";
  if (pr.state === "draft") return "draft";
  if (
    pr.ci?.state === "failed" ||
    pr.required_checks?.state === "failing" ||
    pr.review === "changes_requested" ||
    pr.mergeable === "conflicts"
  )
    return "failed";
  if (prMergeReady(pr)) return "ready";
  if (pr.ci?.state === "running") return "running";
  return "open";
}

export function prSectionSignature(input: PRSectionInput): string {
  return JSON.stringify({
    links: input.links.map((l) => [l.project_id, l.project_name, l.url]),
    rows: input.rows ?? null,
    failed: input.failed,
  });
}

const STATE_LABEL: Record<PRState, string> = {
  open: "lib.pr_section.state.open",
  draft: "lib.pr_section.state.draft",
  merged: "lib.pr_section.state.merged",
  closed: "lib.pr_section.state.closed",
};

const STATE_TONE: Record<PRState, BadgeTone> = {
  open: "neutral",
  draft: "neutral",
  merged: "accent",
  closed: "muted",
};

const REVIEW_LABEL: Record<ReviewState, string> = {
  none: "lib.pr_section.review.none",
  pending: "lib.pr_section.review.pending",
  approved: "lib.pr_section.review.approved",
  changes_requested: "lib.pr_section.review.changes_requested",
};

const REVIEW_ICON: Partial<Record<ReviewState, string>> = {
  pending: "i-eye",
  approved: "i-check",
  changes_requested: "i-alert",
};

const MERGEABLE_LABEL: Record<Mergeable, string> = {
  ready: "lib.pr_section.mergeable.ready",
  blocked: "lib.pr_section.mergeable.blocked",
  behind: "lib.pr_section.mergeable.behind",
  conflicts: "lib.pr_section.mergeable.conflicts",
  unknown: "lib.pr_section.mergeable.unknown",
};

const CI_ICON: Record<Exclude<CIState, "none">, string> = {
  running: "i-refresh",
  passed: "i-check",
  failed: "i-x",
};

const REVIEW_TONE: Partial<Record<ReviewState, GlyphTone>> = {
  pending: "warn",
  approved: "ok",
  changes_requested: "danger",
};

const EDGE: Record<PRTone, RowGroupEdge | true> = {
  ready: "ok",
  failed: "danger",
  running: "info",
  merged: "special",
  error: "warn",
  closed: true,
  draft: true,
  open: true,
};

const CI_TONE: Record<Exclude<CIState, "none">, BadgeTone> = {
  running: "info",
  passed: "ok",
  failed: "danger",
};

export function prSectionHTML(input: PRSectionInput, deps: PRSectionDeps): string {
  if (!input.links.length) return "";
  const byProject = new Map((input.rows ?? []).map((r) => [r.project_id, r]));
  const rows = input.links
    .map((link) => {
      const pr = byProject.get(link.project_id);
      if (pr?.url === link.url) {
        if (pr.error === PR_NO_CREDENTIAL) return credentialRowHTML(link);
        return pr.error ? plainRowHTML(link, pr.error_message ?? "") : rowHTML(pr, deps);
      }
      if (input.rows === undefined && !input.failed) return loadingRowHTML(link);
      return plainRowHTML(link, "");
    })
    .join("");
  const note = input.failed
    ? noteHTML({
        text: t("lib.pr_section.load_failed"),
        cls: "pr-note",
        attrs: { role: "status" },
      })
    : "";
  return `${sectionHeadHTML({ title: t("lib.pr_section.title"), count: input.links.length })}
      ${note}
      <div class="pr-list">${rows}</div>`;
}

export function prDetailId(projectID: string): string {
  return `pr-detail-${projectID}`;
}

function rowHTML(pr: PullRequestStatus, deps: PRSectionDeps): string {
  const open = deps.openKeys.has(pr.project_id);
  const title = pr.title ?? pr.url;
  const detailId = prDetailId(pr.project_id);
  const head = listRowHTML({
    as: "button",
    size: "sm",
    wrap: true,
    expanded: open,
    leadHTML: badgeHTML(`#${pr.number ?? ""}`, "neutral", { mono: true, cls: "pr-num" }),
    title,
    titleAttrs: { title: `${pr.project_name} · ${title}` },
    asideHTML: `<span class="pr-indicators">${indicatorsHTML(pr)}</span>`,
    attrs: { "data-pr-toggle": pr.project_id, "aria-controls": detailId },
  });
  const facts = FACTS.map((f) => ({ label: t(f.label), valueHTML: f.value(pr) })).filter(
    (f) => f.valueHTML !== "",
  );
  const hint =
    pr.ci?.source === "actions"
      ? noteHTML({ size: "xs", text: t("lib.pr_section.ci.actions_only"), cls: "pr-hint" })
      : "";
  const detail = `<div class="row-detail pr-detail" id="${esc(detailId)}"${open ? "" : " hidden"}>${factsHTML(facts)}${hint}${githubLinkHTML(pr.url)}</div>`;
  const tone = prTone(pr);
  return rowGroupBoxedHTML(head + detail, {
    edge: EDGE[tone],
    cls: "pr-row",
    attrs: { "data-key": pr.project_id, "data-pr-tone": tone },
  });
}

function indicatorsHTML(pr: PullRequestStatus): string {
  return [statePillHTML(pr), ciChipHTML(pr.ci), reviewIconHTML(pr), readyHTML(pr)].join("");
}

function statePillHTML(pr: PullRequestStatus): string {
  if (!pr.state || pr.state === "open") return "";
  return badgeHTML(t(STATE_LABEL[pr.state]), STATE_TONE[pr.state], {
    shape: "pill",
    attrs: { "data-pr-state": pr.state },
  });
}

function ciChipHTML(ci?: PRCI): string {
  if (!ci || ci.state === "none" || !ci.total) return "";
  const icon = (CI_ICON as Partial<Record<string, string>>)[ci.state];
  if (!icon) return "";
  const tip = t("lib.pr_section.ci.tooltip", {
    passed: ci.passed,
    failed: ci.failed,
    running: ci.running,
    total: ci.total,
  });
  return badgeHTML(`${ci.passed}/${ci.total}`, CI_TONE[ci.state], {
    shape: "pill",
    icon,
    spin: ci.state === "running",
    title: tip,
    attrs: { "aria-label": tip, "data-pr-ci": ci.state },
  });
}

function reviewIconHTML(pr: PullRequestStatus): string {
  const id = pr.review ? REVIEW_ICON[pr.review] : undefined;
  if (!pr.review || !id) return "";
  const label = t(REVIEW_LABEL[pr.review]);
  return glyphHTML({
    icon: id,
    size: "sm",
    tone: REVIEW_TONE[pr.review],
    label,
    attrs: { "data-pr-review": pr.review },
  });
}

function readyHTML(pr: PullRequestStatus): string {
  if (!prMergeReady(pr)) return "";
  const label = t("lib.pr_section.ready_hint");
  return badgeHTML(t("lib.pr_section.ready"), "ok", {
    shape: "pill",
    icon: "i-check",
    title: label,
    attrs: { "data-pr-state": "ready" },
  });
}

interface Fact {
  label: string;
  value: (pr: PullRequestStatus) => string;
}

const FACTS: Fact[] = [
  { label: "lib.pr_section.facts.project", value: (pr) => esc(pr.project_name) },
  {
    label: "lib.pr_section.facts.files",
    value: (pr) =>
      pr.changed_files === undefined
        ? ""
        : esc(t("lib.pr_section.files_count", { count: pr.changed_files })),
  },
  {
    label: "lib.pr_section.facts.lines",
    value: (pr) =>
      pr.additions === undefined && pr.deletions === undefined
        ? ""
        : `${noteHTML({ tag: "span", tone: "ok", text: `+${pr.additions ?? 0}` })} ${noteHTML({ tag: "span", tone: "danger", text: `−${pr.deletions ?? 0}` })}`,
  },
  {
    label: "lib.pr_section.facts.commits",
    value: (pr) => (pr.commits === undefined ? "" : String(pr.commits)),
  },
  {
    label: "lib.pr_section.facts.branch",
    value: (pr) => (pr.head ? `${cellCodeHTML(pr.head)} → ${cellCodeHTML(pr.base ?? "")}` : ""),
  },
  {
    label: "lib.pr_section.facts.ci",
    value: (pr) =>
      !pr.ci || pr.ci.state === "none"
        ? esc(t("lib.pr_section.ci.none"))
        : esc(
            t("lib.pr_section.ci.detail", {
              passed: pr.ci.passed,
              failed: pr.ci.failed,
              running: pr.ci.running,
              total: pr.ci.total,
            }),
          ),
  },
  {
    label: "lib.pr_section.facts.required",
    value: (pr) =>
      !pr.required_checks || pr.required_checks.state === "none"
        ? ""
        : esc(requiredChecksText(pr.required_checks)),
  },
  {
    label: "lib.pr_section.facts.review",
    value: (pr) => (pr.review ? esc(t(REVIEW_LABEL[pr.review])) : ""),
  },
  {
    label: "lib.pr_section.facts.mergeable",
    value: (pr) =>
      pr.state === "open" || pr.state === "draft"
        ? esc(t(MERGEABLE_LABEL[pr.mergeable ?? "unknown"]))
        : "",
  },
  {
    label: "lib.pr_section.facts.updated",
    value: (pr) =>
      pr.updated_at
        ? `<time datetime="${esc(pr.updated_at)}" title="${esc(fmtDate(pr.updated_at))}">${esc(runAgoLabel(pr.updated_at))}</time>`
        : "",
  },
];

function githubLinkHTML(raw: string): string {
  const url = safeUrl(raw);
  if (!url) return "";
  return buttonHTML({
    label: t("lib.pr_section.open_on_github"),
    icon: "github",
    size: "sm",
    href: url,
    cls: "pr-gh-link",
    attrs: NEW_TAB,
  });
}

interface LinkRow {
  title: string;
  meta?: string;
  detailHTML?: string;
  state: "plain" | "error" | "credential";
}

function linkRowHTML(link: PRLink, o: LinkRow): string {
  const url = safeUrl(link.url);
  const row = listRowHTML({
    size: "sm",
    wrap: true,
    clamp: 2,
    leadHTML: icoSvg("i-github"),
    title: o.title,
    titleHref: url || undefined,
    titleAttrs: url ? NEW_TAB : undefined,
    meta: o.meta,
    attrs: o.meta ? { title: o.meta } : undefined,
  });
  return rowGroupBoxedHTML(row + (o.detailHTML ?? ""), {
    edge: o.state === "error" ? "warn" : true,
    cls: "pr-row",
    attrs: { "data-key": link.project_id, "data-pr-tone": o.state },
  });
}

function plainRowHTML(link: PRLink, why: string): string {
  const name = link.project_name || link.project_id;
  return linkRowHTML(link, {
    title: safeUrl(link.url) ? t("lib.pr_section.pr_of", { project: name }) : name,
    meta: why || undefined,
    state: why ? "error" : "plain",
  });
}

export function prNumberOf(url: string): string {
  return url.match(/\/pull\/(\d+)/)?.[1] ?? "";
}

function credentialRowHTML(link: PRLink): string {
  const num = prNumberOf(link.url);
  const callout = calloutHTML({
    tone: "warn",
    band: true,
    icon: "i-warn",
    bodyHTML: `${esc(t("lib.pr_section.no_credential"))} <a href="/credentials/">${esc(t("lib.pr_section.add_credential"))}</a>`,
  });
  return linkRowHTML(link, {
    title: num
      ? t("lib.pr_section.pr_number", { number: num })
      : t("lib.pr_section.pr_of", { project: link.project_name || link.project_id }),
    detailHTML: callout,
    state: "credential",
  });
}

function loadingRowHTML(link: PRLink): string {
  const busy = esc(t("lib.pr_section.loading", { project: link.project_name || link.project_id }));
  const row = listRowHTML({
    size: "sm",
    leadHTML: skeletonHTML({ shape: "chip" }),
    titleHTML: `${skeletonHTML({ cls: "pr-skel-title" })}<span class="visually-hidden">${busy}</span>`,
    asideHTML: skeletonHTML({ shape: "chip" }),
  });
  return rowGroupBoxedHTML(row, {
    edge: true,
    cls: "pr-row",
    attrs: { "data-key": link.project_id, "data-pr-tone": "loading", "aria-busy": "true" },
  });
}

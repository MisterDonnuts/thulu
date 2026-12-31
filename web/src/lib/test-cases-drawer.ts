import { t } from "../i18n";
import { authorLabel, type Viewer } from "./activity";
import { slugifySection } from "./markdown";
import { attachmentIDFromURL, mediaKind } from "./media";
import { fmtDate } from "./time";
import {
  SETTABLE_STATUS,
  priorityLabel,
  runAgoLabel,
  statusLook,
  type TestCase,
  type TestCasePriority,
  type TestCaseRun,
  type TestCaseStatus,
} from "./test-cases";
import { missingLine, type RunAgent, type RunCasesBlock } from "./test-case-run";
import { caseStatusWord } from "./tests-view";
import {
  badgeHTML,
  buttonHTML,
  calloutHTML,
  checkGroupHTML,
  checkHTML,
  disclosureHTML,
  esc,
  factsHTML,
  fieldControlAttrs,
  fieldErrorHTML,
  fieldHTML,
  formErrorHTML,
  inputHTML,
  mdHTML,
  metaLineHTML,
  noteHTML,
  panelHTML,
  selectHTML,
  tagHTML,
  textareaHTML,
  thumbHTML,
  NEW_TAB,
  type Attrs,
} from "./ui";

export interface TcReport {
  id: string;
  title: string;
  body: string;
}

export interface TcAttachment {
  id: string;
  filename: string;
  mime_type?: string;
}

export interface TestCasesInput {
  cases: TestCase[];
  attachments: TcAttachment[];
  comments: Array<{ id: string }>;
  reports?: TcReport[];
  body: string;
}

export interface TestCasesDeps {
  md: (src: string) => string;
  attachmentURL: (id: string) => string;
  openReports: ReadonlySet<string>;
  runCases?: { block: RunCasesBlock; reason: string };
  viewer?: Viewer | null;
  readOnly?: boolean;
}

const PRIORITIES: TestCasePriority[] = ["low", "medium", "high", "critical"];

export function hasTestCasesSection(body: string): boolean {
  let fence = false;
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (m && slugifySection(m[1]) === "test-cases") return true;
  }
  return false;
}

function offersImport(input: TestCasesInput): boolean {
  return input.cases.length === 0 && hasTestCasesSection(input.body);
}

export function offersRemoveSection(input: Pick<TestCasesInput, "cases" | "body">): boolean {
  return input.cases.length > 0 && hasTestCasesSection(input.body);
}

export function testCasesSignature(input: TestCasesInput): string {
  const atts = new Set(input.attachments.map((a) => a.id));
  const comments = new Set(input.comments.map((c) => c.id));
  const reports = new Map((input.reports ?? []).map((rep) => [rep.id, rep]));
  const report = (id: string) => {
    const rep = reports.get(id);
    return rep ? `${rep.title.length}:${rep.body.length}` : input.reports ? "gone" : "?";
  };
  const refs = (r: TestCaseRun) =>
    [r.video_attachment_id, r.take_attachment_id, ...r.capture_attachment_ids]
      .map((id) => (id && atts.has(id) ? 1 : 0))
      .join("") +
    (r.comment_id && comments.has(r.comment_id) ? 1 : 0) +
    (r.report_id ? report(r.report_id) : "");
  return JSON.stringify({
    imp: offersImport(input),
    rm: offersRemoveSection(input),
    cases: input.cases.map((c) => [
      c.key,
      c.title,
      c.description,
      c.steps,
      c.expected,
      c.covers ?? [],
      c.preconditions ?? "",
      c.priority,
      c.status,
      c.covered,
      c.position,
      (c.runs ?? []).map((r) => `${r.id}:${refs(r)}`),
    ]),
  });
}

export function plainReportTitle(title: string): string {
  return title.replace(/^(?:\p{Extended_Pictographic}️?\s*)+/u, "").trim();
}

export function testCasesToolsHTML(
  input: TestCasesInput,
  deps: Pick<TestCasesDeps, "runCases" | "readOnly">,
): { actions: string; notes: string } {
  const { cases } = input;
  if (deps.readOnly) return { actions: "", notes: "" };
  const importBtn = offersImport(input)
    ? buttonHTML({
        label: t("lib.test_cases_drawer.buttons.import"),
        variant: "ghost",
        size: "sm",
        title: t("lib.test_cases_drawer.hints.import"),
        attrs: { "data-tc-act": "import" },
      })
    : "";
  const run = deps.runCases;
  const runBtn =
    run && cases.length
      ? buttonHTML({
          label: t("lib.test_cases_drawer.buttons.run"),
          size: "sm",
          icon: "play",
          disabled: !!run.block,
          title: run.block ? run.reason : undefined,
          attrs: { "data-tc-act": "run" },
        })
      : "";
  const runNote =
    run?.block && cases.length
      ? calloutHTML({
          tone: "warn",
          icon: "warn",
          body: run.reason,
          actionsHTML: buttonHTML({
            label: t("lib.test_cases_drawer.buttons.open_agents"),
            href: "/agents/",
            variant: "ghost",
            size: "sm",
          }),
          cls: "tc-run-off",
          attrs: { role: "status" },
        })
      : "";
  const removeNote = offersRemoveSection(input)
    ? calloutHTML({
        tone: "warn",
        body: t("lib.test_cases_drawer.notices.section_left"),
        actionsHTML: buttonHTML({
          label: t("lib.test_cases_drawer.buttons.remove_section"),
          variant: "ghost",
          size: "sm",
          attrs: { "data-tc-act": "remove-section" },
        }),
        attrs: { role: "status" },
      })
    : "";
  const add = buttonHTML({
    label: t("lib.test_cases_drawer.buttons.add"),
    size: "sm",
    icon: "plus",
    attrs: { "data-tc-act": "add" },
  });
  return { actions: importBtn + runBtn + add, notes: runNote + removeNote };
}

export function manualFieldsHTML(c: TestCase): string {
  const id = `tc-status-${c.key}`;
  return `<div class="tc-bar">
            ${fieldHTML({
              label: t("lib.test_cases_drawer.labels.status"),
              for: id,
              layout: "inline",
              control: statusSelectHTML(c, id),
            })}
            ${checkHTML({
              label: t("lib.test_cases_drawer.labels.covered"),
              checked: c.covered,
              inputAttrs: {
                "data-tc-act": "covered",
                "aria-label": t("lib.test_cases_drawer.labels.covered_aria", { key: c.key }),
              },
              attrs: { title: t("lib.test_cases_drawer.hints.covered") },
            })}
          </div>`;
}

function statusSelectHTML(c: TestCase, id: string): string {
  const choices = SETTABLE_STATUS.includes(c.status)
    ? SETTABLE_STATUS
    : [c.status, ...SETTABLE_STATUS];
  return selectHTML({
    size: "sm",
    value: c.status,
    options: choices.map((s) => ({ value: s, label: caseStatusWord(s) })),
    attrs: {
      id,
      "data-tc-act": "status",
      "aria-label": t("lib.test_cases_drawer.labels.status_of", { key: c.key }),
    },
  });
}

function verdictPillHTML(v: TestCaseStatus): string {
  const { tone, edge } = statusLook(v);
  return badgeHTML(caseStatusWord(v), tone, { shape: "pill", edge });
}

export function runHTML(r: TestCaseRun, input: TestCasesInput, deps: TestCasesDeps): string {
  const att = (id: string) => (id ? input.attachments.find((a) => a.id === id) : undefined);
  const links: string[] = [];
  const link = (label: string, icon: string, attrs: Attrs, href?: string) =>
    buttonHTML({ label, icon, href, variant: "link", attrs });

  if (r.take_attachment_id) {
    const a = att(r.take_attachment_id);
    links.push(
      a
        ? link(
            t("lib.test_cases_drawer.links.take"),
            "file",
            { ...NEW_TAB, title: a.filename },
            deps.attachmentURL(a.id),
          )
        : goneHTML(t("lib.test_cases_drawer.gone.take")),
    );
  }
  const report = r.report_id ? input.reports?.find((rep) => rep.id === r.report_id) : undefined;
  if (r.report_id) {
    links.push(
      input.reports && !report
        ? goneHTML(t("lib.test_cases_drawer.gone.report"))
        : link(t("lib.test_cases_drawer.links.open_report"), "arrow-up-right", {
            "data-tc-open-report": r.report_id,
          }),
    );
  } else if (r.comment_id) {
    links.push(
      input.comments.some((c) => c.id === r.comment_id)
        ? link(t("lib.test_cases_drawer.links.report"), "message", {
            "data-tc-report": r.comment_id,
          })
        : goneHTML(t("lib.test_cases_drawer.gone.report")),
    );
  }

  const by = metaLineHTML(
    [
      {
        html: `<time datetime="${esc(r.ran_at)}">${esc(runAgoLabel(r.ran_at))}</time>`,
        attrs: { title: fmtDate(r.ran_at) },
      },
      ...(r.author ? [authorLabel({ author: r.author, source: "user" }, deps.viewer)] : []),
      ...links.map((html) => ({ html })),
    ],
    { tag: "span" },
  );
  const observed = r.observed
    ? factsHTML([{ label: t("lib.test_cases_drawer.labels.observed"), value: r.observed }])
    : "";
  return `<article class="tv-stack">
          <header class="tc-run-head">${verdictPillHTML(r.verdict)}${by}</header>
          ${observed}
          ${r.note ? mdHTML(deps.md(r.note), { compact: true }) : ""}
          ${evidenceHTML(r, input, deps)}
          ${report ? reportHTML(r, report, deps) : ""}
        </article>`;
}

function goneHTML(text: string): string {
  return noteHTML({ tag: "span", text });
}

export function evidenceHTML(
  r: TestCaseRun,
  input: Pick<TestCasesInput, "attachments">,
  deps: Pick<TestCasesDeps, "attachmentURL">,
): string {
  const att = (id: string) => (id ? input.attachments.find((a) => a.id === id) : undefined);
  const ids = [r.video_attachment_id, ...r.capture_attachment_ids].filter((id) => id && att(id));
  const thumb = (a: TcAttachment, label: string, video = false) =>
    thumbHTML({
      src: deps.attachmentURL(a.id),
      video,
      label,
      title: a.filename,
      attrs: { "data-lightbox": a.id, "data-lightbox-set": ids.join(",") },
    });
  const thumbs: string[] = [];
  if (r.video_attachment_id) {
    const v = att(r.video_attachment_id);
    if (!v) {
      thumbs.push(goneHTML(t("lib.test_cases_drawer.gone.video")));
    } else if (mediaKind(v.mime_type, v.filename) === "video") {
      const label = t("lib.test_cases_drawer.links.video", { name: v.filename });
      thumbs.push(thumb(v, label, true));
    } else {
      thumbs.push(fileChipHTML(v, deps));
    }
  }
  const caps = r.capture_attachment_ids;
  const shown = caps.map(att).filter((a): a is TcAttachment => !!a);
  for (const a of shown) {
    thumbs.push(
      mediaKind(a.mime_type, a.filename) === "image" ? thumb(a, a.filename) : fileChipHTML(a, deps),
    );
  }
  if (caps.length && shown.length < caps.length) {
    thumbs.push(goneHTML(t("lib.test_cases_drawer.gone.captures")));
  }
  return thumbs.length ? `<div class="thumb-list">${thumbs.join("")}</div>` : "";
}

function fileChipHTML(a: TcAttachment, deps: Pick<TestCasesDeps, "attachmentURL">): string {
  return tagHTML(a.filename, {
    icon: "file",
    href: deps.attachmentURL(a.id),
    title: a.filename,
    attrs: NEW_TAB,
  });
}

export function withoutEmbeds(body: string, attachmentIds: readonly string[]): string {
  const shown = new Set(attachmentIds.filter(Boolean));
  if (shown.size === 0) return body;
  return body
    .split("\n")
    .filter((line) => {
      const m = /^\s*!\[[^\]]*\]\(([^)\s]+)\)\s*$/.exec(line);
      return !m || !shown.has(attachmentIDFromURL(m[1]));
    })
    .join("\n");
}

function reportHTML(r: TestCaseRun, rep: TcReport, deps: TestCasesDeps): string {
  const title = plainReportTitle(rep.title);
  return disclosureHTML({
    variant: "row",
    inset: true,
    cls: "tc-report",
    open: deps.openReports.has(r.id),
    attrs: { "data-run": r.id },
    summary: t("lib.test_cases_drawer.links.report"),
    meta: title || undefined,
    bodyHTML: mdHTML(
      deps.md(withoutEmbeds(rep.body, [r.video_attachment_id, ...r.capture_attachment_ids])),
      { compact: true, cls: "tc-report-body" },
    ),
  });
}

export function reportsNewestFirst<R extends { created_at: string }>(reports: R[]): R[] {
  return [...reports].sort((a, b) =>
    a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0,
  );
}

export interface ReportFiles<A, R> {
  report: R;
  files: A[];
}

export function groupFilesByReport<
  A extends { id: string },
  R extends TcReport & { created_at: string },
>(files: A[], reports: R[]): { groups: Array<ReportFiles<A, R>>; loose: A[] } {
  const byId = new Map(files.map((f) => [f.id, f]));
  const taken = new Set<string>();
  const groups: Array<ReportFiles<A, R>> = [];
  for (const report of reportsNewestFirst(reports)) {
    const mine: A[] = [];
    for (const m of report.body.matchAll(/\]\(([^)\s]+)\)/g)) {
      const id = attachmentIDFromURL(m[1]);
      const f = id ? byId.get(id) : undefined;
      if (f && !taken.has(f.id)) {
        taken.add(f.id);
        mine.push(f);
      }
    }
    if (mine.length) groups.push({ report, files: mine });
  }
  return { groups, loose: files.filter((f) => !taken.has(f.id)) };
}

export type TcFormIds = Record<
  "title" | "priority" | "agent" | "url" | "compare" | "cases" | "error",
  string
>;

export function tcFormIds(base: string): TcFormIds {
  return {
    title: `${base}-title`,
    priority: `${base}-priority`,
    agent: `${base}-agent`,
    url: `${base}-url`,
    compare: `${base}-compare`,
    cases: `${base}-cases`,
    error: `${base}-error`,
  };
}

export type TcFormField = "title" | "url" | "compare" | "cases";

export function caseFormProblem(f: Pick<CaseFields, "title">): TcFormField | null {
  return f.title.trim() ? null : "title";
}

const httpURL = (u: string) => /^https?:\/\/\S+$/i.test(u);

export function runCasesProblem(f: {
  url: string;
  compare: string;
  keys: readonly string[];
}): TcFormField | null {
  if (!httpURL(f.url.trim())) return "url";
  if (f.compare.trim() && !httpURL(f.compare.trim())) return "compare";
  return f.keys.length ? null : "cases";
}

function formFootHTML(errorId: string, submit: string, submitOff = false): string {
  return `${formErrorHTML({ id: errorId })}
        <div class="form-actions">
          ${buttonHTML({ label: t("common.buttons.cancel"), variant: "ghost", size: "sm", attrs: { "data-tc-act": "cancel" } })}
          ${buttonHTML({ label: submit, variant: "primary", size: "sm", type: "submit", disabled: submitOff })}
        </div>`;
}

function caseBoxHTML(cls: string, bodyHTML: string): string {
  return panelHTML({
    tag: "form",
    cls,
    bodyCls: "form-stack",
    bodyHTML,
    attrs: { novalidate: true },
  });
}

export function runCasesFormHTML(
  cases: TestCase[],
  agents: RunAgent[],
  picked: string,
  base = "tc-run",
): string {
  const ids = tcFormIds(base);
  const missing = missingLine(agents.find((a) => a.type === picked));
  const agentA11y = fieldControlAttrs({ for: ids.agent, error: true, errorText: missing });
  const casesErr = `${ids.cases}-error`;
  const boxes = checkGroupHTML({
    layout: "list",
    labelledBy: `${ids.cases}-label`,
    attrs: { "aria-describedby": casesErr },
    items: cases.map((c) => ({
      name: "case",
      value: c.key,
      checked: true,
      labelHTML: `${noteHTML({ tag: "span", mono: true, text: c.key })} ${esc(c.title)}`,
    })),
  });
  return caseBoxHTML(
    "tc-form tc-run-form",
    `${fieldHTML({
      label: t("lib.test_cases_drawer.run.agent"),
      for: ids.agent,
      errorId: `${ids.agent}-error`,
      error: missing || undefined,
      control: selectHTML({
        value: picked,
        options: agents.map((a) => ({
          value: a.type,
          label: a.missing.length
            ? t("lib.test_cases_drawer.run.agent_missing", { name: a.name })
            : a.name,
        })),
        attrs: { id: ids.agent, name: "agent", ...agentA11y },
      }),
    })}
        <div class="form-row">
          ${fieldHTML({
            label: t("lib.test_cases_drawer.run.url"),
            for: ids.url,
            grow: true,
            errorId: `${ids.url}-error`,
            control: inputHTML({
              type: "url",
              attrs: {
                id: ids.url,
                name: "url",
                required: true,
                autocomplete: "url",
                placeholder: t("lib.test_cases_drawer.run.url_hint"),
              },
            }),
          })}
          ${fieldHTML({
            label: t("lib.test_cases_drawer.run.compare"),
            for: ids.compare,
            optional: true,
            grow: true,
            errorId: `${ids.compare}-error`,
            control: inputHTML({
              type: "url",
              attrs: {
                id: ids.compare,
                name: "compare",
                autocomplete: "url",
                placeholder: t("lib.test_cases_drawer.run.compare_hint"),
              },
            }),
          })}
        </div>
        <div class="field tc-run-cases" id="${esc(ids.cases)}">
          <span class="field-label" id="${esc(ids.cases)}-label">${esc(t("lib.test_cases_drawer.run.cases"))}</span>
          ${boxes}
          ${fieldErrorHTML({ id: casesErr })}
        </div>
        ${formFootHTML(ids.error, t("lib.test_cases_drawer.run.start"), !!missing)}`,
  );
}

export type CaseFields = Pick<
  TestCase,
  "title" | "priority" | "description" | "steps" | "expected"
>;

export function testCaseFormHTML(c?: Partial<CaseFields>, base = "tc-add"): string {
  const ids = tcFormIds(base);
  const prio = c?.priority ?? "medium";
  const area = (name: keyof CaseFields, label: string, hint: string) => {
    const id = `${base}-${name}`;
    return fieldHTML({
      label,
      for: id,
      optional: true,
      control: textareaHTML({
        value: c?.[name] ?? "",
        attrs: { id, name, rows: "3", placeholder: hint },
      }),
    });
  };
  return caseBoxHTML(
    "tc-form",
    `<div class="form-row">
          ${fieldHTML({
            label: t("lib.test_cases_drawer.fields.title"),
            for: ids.title,
            grow: true,
            errorId: `${ids.title}-error`,
            control: inputHTML({
              type: "text",
              attrs: {
                id: ids.title,
                name: "title",
                required: true,
                maxlength: "200",
                autocomplete: "off",
                value: c?.title ?? "",
              },
            }),
          })}
          ${fieldHTML({
            label: t("lib.test_cases_drawer.labels.priority"),
            for: ids.priority,
            control: selectHTML({
              value: prio,
              options: PRIORITIES.map((p) => ({ value: p, label: priorityLabel(p) })),
              attrs: { id: ids.priority, name: "priority" },
            }),
          })}
        </div>
        ${area("description", t("lib.test_cases_drawer.fields.description"), t("lib.test_cases_drawer.hints.description"))}
        ${area("steps", t("lib.test_cases_drawer.fields.steps"), t("lib.test_cases_drawer.hints.steps"))}
        ${area("expected", t("lib.test_cases_drawer.fields.expected"), t("lib.test_cases_drawer.hints.expected"))}
        ${formFootHTML(ids.error, t("common.buttons.save"))}`,
  );
}

export function movedPosition(
  cases: Array<Pick<TestCase, "key">>,
  key: string,
  dir: -1 | 1,
): number | null {
  const i = cases.findIndex((c) => c.key === key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= cases.length) return null;
  return j + 1;
}

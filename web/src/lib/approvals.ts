import { t } from "../i18n";
import { historyActor, historyActorKind } from "./history";
import { personName } from "./person";
import { fmtDate } from "./time";
import {
  authorLineHTML,
  badgeHTML,
  buttonHTML,
  emptyStateHTML,
  esc,
  fieldHTML,
  inputHTML,
  mdHTML,
  menuHTML,
  noteHTML,
  panelHTML,
  textareaHTML,
  type Attrs,
  type AuthorLine,
  type BadgeTone,
  type ButtonVariant,
  type MenuEntry,
} from "./ui";

export interface Approval {
  id: string;
  task_id?: string;
  key?: string;
  label: string;
  stage?: string;
  source?: string;
  status: string;
  reason?: string;
  payload?: unknown;
  created_by?: string;
  decided_by?: string;
  decided_note?: string;
  created_at?: string;
  decided_at?: string;
}

export interface LegacyFlag {
  id: string;
  kind?: string;
  label: string;
  status: string;
}

export interface WithApprovals {
  approvals?: Approval[] | null;
  flags?: LegacyFlag[] | null;
  pending_approvals?: number;
}

export type Decision = "approved" | "changes_requested" | "waived";

export function approvalsOf(task: WithApprovals): Approval[] {
  if (Array.isArray(task.approvals)) return task.approvals;
  return (task.flags ?? []).map((f) => ({
    id: f.id,
    key: f.kind,
    label: f.label,
    source: "agent",
    status: f.status === "rejected" ? "changes_requested" : f.status,
  }));
}

export function isSettled(a: Approval): boolean {
  return a.status === "approved" || a.status === "waived";
}

export function pendingApprovalCount(task: WithApprovals): number {
  if (typeof task.pending_approvals === "number") return task.pending_approvals;
  return approvalsOf(task).filter((a) => !isSettled(a)).length;
}

export function decisionNeedsNote(d: Decision): boolean {
  return d !== "approved";
}

export function decisionBody(
  d: Decision,
  note: string,
): { decision: Decision; note?: string } | null {
  const n = note.trim();
  if (decisionNeedsNote(d) && !n) return null;
  return n ? { decision: d, note: n } : { decision: d };
}

const STATUS_KEY: Record<string, string> = {
  pending: "lib.approvals.status.pending",
  approved: "lib.approvals.status.approved",
  changes_requested: "lib.approvals.status.changes_requested",
  waived: "lib.approvals.status.waived",
};

const SOURCE_KEY: Record<string, string> = {
  stage: "lib.approvals.source.stage",
  agent: "lib.approvals.source.agent",
  system: "lib.approvals.source.system",
  person: "lib.approvals.source.person",
};

export function approvalStatusLabel(status: string): string {
  return status in STATUS_KEY ? t(STATUS_KEY[status]) : status;
}

const STATUS_TONE: Record<string, BadgeTone> = {
  pending: "warn",
  approved: "ok",
  changes_requested: "danger",
  waived: "muted",
};

export function approvalStatusBadgeHTML(status: string): string {
  return badgeHTML(approvalStatusLabel(status), STATUS_TONE[status] ?? "neutral", {
    size: "sm",
    attrs: { "data-status": status },
  });
}

export function approvalSourceLabel(source: string): string {
  return source in SOURCE_KEY ? t(SOURCE_KEY[source]) : source;
}

export interface NoteForm {
  id: string;
  decision: Decision;
}

export interface PaneView {
  askOpen?: boolean;
  menuFor?: string | null;
  stageLabel?: (id: string) => string;
  effectOf?: (a: Approval) => string;
  checksHoldOf?: (a: Approval) => string;
  checksWaitOf?: (a: Approval) => string;
  aheadOf?: (a: Approval) => string;
  readOnly?: boolean;
}

export interface ChangesStage {
  id: string;
  label: string;
  position: number;
  initial?: boolean;
  terminal?: boolean;
  virtual?: boolean;
  on_changes_requested?: string;
  changes_kick_back_to?: string;
}

export function kickBackTarget(stages: ChangesStage[], from: ChangesStage): ChangesStage | null {
  const board = stages.filter((s) => !s.virtual).sort((a, b) => a.position - b.position);
  const behind = (id: string | undefined) => {
    const to = board.find((s) => s.id === id);
    return to && to.position < from.position ? to : null;
  };
  const fallback =
    board.find((s) => !s.initial && !s.terminal) ?? board.find((s) => s.initial) ?? board.at(0);
  return behind(from.changes_kick_back_to) ?? behind(fallback?.id) ?? null;
}

export function stageAhead(
  a: Pick<Approval, "stage">,
  taskStage: string,
  stages: ChangesStage[],
): ChangesStage | null {
  if (!a.stage || a.stage === taskStage) return null;
  const to = stages.find((s) => s.id === a.stage);
  const from = stages.find((s) => s.id === taskStage);
  return to && from && to.position > from.position ? to : null;
}

export function approvalLabel(a: Pick<Approval, "key" | "source" | "label">): string {
  return a.key === "test_change" && a.source === "system"
    ? t("lib.approvals.labels.test_change")
    : a.label;
}

export function testChangeFiles(a: Pick<Approval, "key" | "source" | "payload">): string[] {
  if (a.key !== "test_change" || a.source !== "system") return [];
  const files = (a.payload as { files?: unknown } | null | undefined)?.files;
  if (!Array.isArray(files)) return [];
  return files
    .map((f) => (f as { path?: unknown } | null)?.path)
    .filter((p): p is string => typeof p === "string" && p !== "");
}

export function changesEffect(
  a: Pick<Approval, "stage">,
  taskStage: string,
  stages: ChangesStage[],
  agent: string,
  running = false,
): string {
  const st = stages.find((s) => s.id === taskStage);
  const ahead = stageAhead(a, taskStage, stages);
  if (ahead) return t("lib.approvals.effect.ahead", { stage: ahead.label });
  if (!a.stage || a.stage !== taskStage || !st) return t("lib.approvals.effect.record");
  const mode = st.on_changes_requested ?? "resume";
  if (mode === "kick_back") {
    const to = kickBackTarget(stages, st);
    if (to)
      return running
        ? t("lib.approvals.effect.kick_back_deferred", { stage: to.label })
        : t("lib.approvals.effect.kick_back", { stage: to.label });
  }
  if (mode === "stay" || mode === "kick_back")
    return t("lib.approvals.effect.stay", { stage: st.label });
  if (running)
    return agent
      ? t("lib.approvals.effect.resume_deferred", { agent })
      : t("lib.approvals.effect.resume_unnamed_deferred");
  return agent
    ? t("lib.approvals.effect.resume", { agent })
    : t("lib.approvals.effect.resume_unnamed");
}

export function approvalsSig(
  list: Approval[],
  noting: NoteForm | null,
  view: PaneView = {},
): string {
  return (
    list
      .map(
        (a) =>
          `${a.id}:${a.status}:${a.label}:${a.decided_at ?? ""}:${a.decided_note ?? ""}:${view.effectOf?.(a) ?? ""}:${view.checksHoldOf?.(a) ?? ""}:${view.checksWaitOf?.(a) ?? ""}:${view.aheadOf?.(a) ?? ""}`,
      )
      .join("|") +
    `#${noting ? `${noting.id}:${noting.decision}` : ""}#${view.askOpen ? 1 : 0}#${view.menuFor ?? ""}#${view.readOnly ? 1 : 0}`
  );
}

interface ChecksRequirement {
  key: string;
  required_checks?: boolean;
}

export interface ChecksStage {
  id: string;
  required_approvals?: ChecksRequirement[] | null;
}

export function waitsForChecks(a: Approval, stages: readonly ChecksStage[]): boolean {
  if (a.source !== "stage" || !a.stage || !a.key) return false;
  const st = stages.find((s) => s.id === a.stage);
  return !!st?.required_approvals?.some((r) => r.key === a.key && r.required_checks);
}

export function sortApprovals(list: Approval[]): Approval[] {
  return [
    ...list.filter((a) => a.status === "pending"),
    ...list.filter((a) => a.status !== "pending"),
  ];
}

function decidedLine(a: Approval): string {
  if (a.status === "pending" || !a.decided_by) return "";
  const when = a.decided_at ? fmtDate(a.decided_at) : "";
  const key =
    a.status === "approved"
      ? "lib.approvals.decided.approved"
      : a.status === "waived"
        ? "lib.approvals.decided.waived"
        : "lib.approvals.decided.changes_requested";
  return t(key, { who: personName(a.decided_by), when });
}

function apButton(o: {
  label: string;
  variant?: ButtonVariant;
  icon?: string;
  id?: string;
  attrs?: Attrs;
  disabled?: boolean;
}): string {
  return buttonHTML({ ...o, size: "sm" });
}

export function approvalsPaneHTML(
  list: Approval[],
  noting: NoteForm | null,
  view: PaneView = {},
): string {
  const rows =
    list.length === 0
      ? emptyStateHTML({ size: "sm", body: t("lib.approvals.empty") })
      : sortApprovals(list)
          .map((a) => approvalHTML(a, noting?.id === a.id ? noting : null, view))
          .join("");
  if (view.readOnly) return `<div class="ap-list">${rows}</div>`;
  const open = !!view.askOpen;
  return `<div class="ap-list">${rows}</div>
    <div class="ap-ask">
      ${apButton({
        label: t("lib.approvals.add_title"),
        icon: "plus",
        id: "ap-ask-open",
        attrs: { "aria-expanded": String(open), "aria-controls": "ap-form", hidden: open },
      })}
      ${panelHTML({
        id: "ap-form",
        tag: "div",
        as: "h3",
        pad: "md",
        title: t("lib.approvals.add_title"),
        bodyCls: "form-stack",
        bodyHTML:
          fieldHTML({
            label: t("lib.approvals.label_label"),
            for: "ap-label",
            control: inputHTML({
              attrs: { id: "ap-label", placeholder: t("lib.approvals.label_placeholder") },
            }),
          }) +
          fieldHTML({
            label: t("lib.approvals.reason_label"),
            for: "ap-reason",
            control: inputHTML({
              attrs: { id: "ap-reason", placeholder: t("lib.approvals.reason_placeholder") },
            }),
          }),
        footHTML:
          apButton({ label: t("lib.approvals.add"), id: "ap-add" }) +
          apButton({ label: t("common.buttons.cancel"), variant: "ghost", id: "ap-ask-cancel" }),
        attrs: { hidden: !open },
      })}
    </div>`;
}

function sourceText(a: Approval, stageLabel?: (id: string) => string): string {
  const source = a.source ?? "agent";
  if (source === "stage" && a.stage)
    return t("lib.approvals.source.stage_named", {
      stage: stageLabel ? stageLabel(a.stage) : a.stage,
    });
  return approvalSourceLabel(source);
}

export function approvalAuthor(a: Approval, stageLabel?: (id: string) => string): AuthorLine {
  if (!a.created_by) return { name: sourceText(a, stageLabel), kind: "system" };
  const stage =
    a.source === "stage" && a.stage ? (stageLabel ? stageLabel(a.stage) : a.stage) : undefined;
  return { name: historyActor(a.created_by), kind: historyActorKind(a.created_by), stage };
}

function testChangeFilesHTML(a: Approval): string {
  const files = testChangeFiles(a);
  if (!files.length) return "";
  const items = files.map((f) => `<li><code>${esc(f)}</code></li>`).join("");
  return mdHTML(
    `<p>${esc(t("lib.approvals.test_change_files", { count: files.length }))}</p><ul>${items}</ul>`,
    { compact: true, cls: "approval-files" },
  );
}

function approvalHTML(a: Approval, noting: NoteForm | null, view: PaneView): string {
  const pending = a.status === "pending";
  const menuOpen = view.menuFor === a.id;
  const deletable = a.source !== "stage";
  const decide = (d: Decision) =>
    d === "approved"
      ? t("lib.approvals.approve")
      : d === "changes_requested"
        ? t("lib.approvals.request_changes")
        : t("lib.approvals.waive");
  const item = (action: string, title: string, icon: string, danger = false): MenuEntry => ({
    title,
    icon,
    danger,
    attrs: { "data-ap": action, "data-id": a.id },
  });
  const ahead = view.aheadOf?.(a) ?? "";
  const others = (["approved", "changes_requested", "waived"] as Decision[]).filter(
    (d) => d !== a.status && !(ahead && d === "changes_requested"),
  );
  const entries: MenuEntry[] = pending
    ? []
    : others.map((d) =>
        item(d, decide(d), d === "approved" ? "i-check" : d === "waived" ? "i-minus" : "i-edit"),
      );
  if (deletable) {
    if (entries.length) entries.push({ sep: true });
    entries.push(item("delete", t("common.buttons.delete"), "i-trash", true));
  }
  const menu = menuOpen
    ? menuHTML(entries, {
        label: t("lib.approvals.more_actions", { label: approvalLabel(a) }),
        open: true,
        cls: "ap-pop",
      })
    : "";
  const menuBtn =
    view.readOnly || (pending && !deletable)
      ? ""
      : buttonHTML({
          iconOnly: true,
          icon: "more",
          label: t("lib.approvals.more_actions", { label: approvalLabel(a) }),
          size: "sm",
          variant: "ghost",
          cls: "ap-menu-btn",
          attrs: {
            "data-ap-menu": a.id,
            "aria-haspopup": "menu",
            "aria-expanded": String(menuOpen),
          },
        });
  const effect = view.effectOf?.(a) ?? "";
  const effectID = `ap-effect-${a.id}`;
  const effectLine = effect ? noteHTML({ id: effectID, size: "xs", text: effect }) : "";
  const changesAttrs: Attrs = { "data-ap": "changes_requested", "data-id": a.id };
  if (ahead && effect) changesAttrs["aria-describedby"] = effectID;
  const decided = decidedLine(a);
  let body = "";
  if (pending && !view.readOnly) {
    const note = fieldHTML({
      label: t("lib.approvals.note_label"),
      for: `ap-note-${a.id}`,
      help: t("lib.approvals.note_hint"),
      errorId: `ap-note-${a.id}-error`,
      control: textareaHTML({
        attrs: {
          id: `ap-note-${a.id}`,
          "data-ap-note-for": a.id,
          rows: 2,
          "aria-describedby": `ap-note-${a.id}-help`,
          placeholder: t("lib.approvals.note_placeholder"),
        },
      }),
    });
    const hold = view.checksHoldOf?.(a) ?? "";
    const wait = hold ? "" : (view.checksWaitOf?.(a) ?? "");
    const holdText = hold
      ? t("lib.approvals.checks_hold", { reason: hold })
      : wait
        ? t("lib.approvals.checks_wait", { reason: wait })
        : "";
    const holdLine = holdText
      ? noteHTML({
          id: `ap-checks-${a.id}`,
          size: "xs",
          tone: "warn",
          text: holdText,
          attrs: { role: "status", "data-ap-checks": true },
        })
      : "";
    const approveAttrs: Attrs = { "data-ap": "approved", "data-id": a.id };
    if (hold || wait) approveAttrs["aria-describedby"] = `ap-checks-${a.id}`;
    body = `${note}
      ${holdLine}
      <div class="form-actions">
        ${apButton({ label: t("lib.approvals.approve"), variant: "primary", attrs: approveAttrs, disabled: !!hold })}
        ${apButton({ label: t("lib.approvals.request_changes"), disabled: !!ahead, attrs: changesAttrs })}
        ${apButton({ label: t("lib.approvals.waive"), variant: "ghost", attrs: { "data-ap": "waived", "data-id": a.id } })}
      </div>
      ${effectLine}`;
  } else if (noting && !view.readOnly) {
    body = `${textareaHTML({
      attrs: {
        "data-ap-note": true,
        rows: 2,
        "aria-label": t("lib.approvals.note_label"),
        placeholder:
          noting.decision === "waived"
            ? t("lib.approvals.waive_placeholder")
            : t("lib.approvals.changes_placeholder"),
      },
    })}
        <div class="form-actions">
          ${apButton({
            label:
              noting.decision === "waived"
                ? t("lib.approvals.confirm_waive")
                : t("lib.approvals.confirm_changes"),
            attrs: { "data-ap": "confirm", "data-id": a.id },
          })}
          ${apButton({ label: t("common.buttons.cancel"), variant: "ghost", attrs: { "data-ap": "dismiss", "data-id": a.id } })}
        </div>
        ${noting.decision === "changes_requested" ? effectLine : ""}`;
  }
  const text = (value: string | undefined) =>
    value ? noteHTML({ tag: "div", tone: "neutral", cls: "ap-text", text: value }) : "";
  const inside = [
    text(a.reason),
    testChangeFilesHTML(a),
    decided ? noteHTML({ size: "xs", text: decided }) : "",
    text(a.decided_note),
    body,
  ].join("");
  return panelHTML({
    tag: "article",
    as: "h3",
    pad: "md",
    cls: "approval",
    titleHTML: a.key
      ? `<span title="${esc(t("lib.approvals.key_title", { key: a.key }))}">${esc(approvalLabel(a))}</span>`
      : esc(approvalLabel(a)),
    statusHTML:
      approvalStatusBadgeHTML(a.status) + authorLineHTML(approvalAuthor(a, view.stageLabel)),
    actionsHTML: menuBtn ? `<span class="ap-menu-wrap">${menuBtn}${menu}</span>` : "",
    bodyCls: "form-stack",
    bodyHTML: inside,
    attrs: { "data-approval": a.id, "data-pending": pending },
  });
}

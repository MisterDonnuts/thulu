import { t } from "../i18n";
import { namesSecret } from "./secret-text";
import {
  attrsHTML,
  buttonHTML,
  checkHTML,
  esc,
  fieldErrorHTML,
  formSectionHTML,
  inputHTML,
  noteHTML,
  tagHTML,
  textareaHTML,
} from "./ui";

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionItem {
  header?: string;
  question: string;
  options?: QuestionOption[];
  multi_select?: boolean;
  allow_other?: boolean;
}

export interface QuestionPayload {
  kind?: string;
  blocking?: boolean;
  context?: string;
  questions?: QuestionItem[];
  default?: string;
  needs_credential?: boolean;
}

export interface QuestionAnswer {
  question_index: number;
  selected?: string[];
  other?: string;
}

export interface AnswerBody {
  answers: QuestionAnswer[];
  note?: string;
}

export interface TaskQuestion {
  id: string;
  task_id?: string;
  comment_id: string;
  agent?: string;
  stage?: string;
  kind: string;
  blocking?: boolean;
  payload?: QuestionPayload | null;
  status: string;
  answers?: QuestionAnswer[] | AnswerBody | null;
  note?: string;
  answered_by?: string;
  answered_at?: string;
  delivery?: string;
  created_at?: string;
  provisional_default?: string;
}

export interface QuestionDraft {
  selected: string[][];
  other: string[];
  note: string;
  noteOpen?: boolean;
}

export function questionsByComment(qs: TaskQuestion[] | undefined): Map<string, TaskQuestion> {
  const out = new Map<string, TaskQuestion>();
  for (const q of qs ?? []) if (q.comment_id) out.set(q.comment_id, q);
  return out;
}

export function questionItems(q: TaskQuestion): QuestionItem[] {
  return q.payload?.questions ?? [];
}

export function isBlocker(q: TaskQuestion): boolean {
  return q.kind === "blocker" || q.payload?.kind === "blocker";
}

export function isBlocking(q: TaskQuestion): boolean {
  return (q.blocking ?? q.payload?.blocking) !== false;
}

export function allowsOther(item: QuestionItem): boolean {
  return (item.options ?? []).length === 0 || item.allow_other !== false;
}

export function emptyDraft(q: TaskQuestion): QuestionDraft {
  const n = questionItems(q).length;
  return {
    selected: Array.from({ length: n }, () => []),
    other: Array.from({ length: n }, () => ""),
    note: "",
  };
}

export function packDraft(d: QuestionDraft): string {
  const empty =
    !d.noteOpen && !d.note && !d.other.some(Boolean) && !d.selected.some((s) => s.length);
  return empty ? "" : JSON.stringify(d);
}

const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

export function unpackDraft(q: TaskQuestion, text: string): QuestionDraft {
  const none = emptyDraft(q);
  if (!text) return none;
  let kept: Partial<Record<keyof QuestionDraft, unknown>> | null;
  try {
    kept = JSON.parse(text) as typeof kept;
  } catch {
    return none;
  }
  const n = none.other.length;
  const { selected, other, note, noteOpen } = kept ?? {};
  if (!Array.isArray(selected) || selected.length !== n || !selected.every(isTexts)) return none;
  if (!isTexts(other) || other.length !== n || typeof note !== "string") return none;
  return { selected, other, note, ...(noteOpen === true ? { noteOpen } : {}) };
}

export function asksForSecret(q: TaskQuestion): boolean {
  return (
    q.payload?.needs_credential === true ||
    questionItems(q).some((item) => namesSecret(`${item.header ?? ""} ${item.question}`))
  );
}

export function toggleOption(
  draft: QuestionDraft,
  index: number,
  label: string,
  multi: boolean,
): QuestionDraft {
  const selected = draft.selected.map((s) => [...s]);
  const cur = selected[index] ?? [];
  if (!multi) selected[index] = [label];
  else selected[index] = cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label];
  return { ...draft, selected };
}

export interface AnswerProblem {
  reason: "unanswered";
  index: number;
}

export function answerProblem(q: TaskQuestion, draft: QuestionDraft): AnswerProblem | null {
  const items = questionItems(q);
  for (let i = 0; i < items.length; i++) {
    const picked = (draft.selected[i] ?? []).length > 0;
    const wrote = allowsOther(items[i]) && (draft.other[i] ?? "").trim() !== "";
    if (!picked && !wrote) return { reason: "unanswered", index: i };
  }
  return null;
}

export function answerProblemMessage(q: TaskQuestion, p: AnswerProblem): string {
  const items = questionItems(q);
  const item = p.index < items.length ? items[p.index] : undefined;
  const header = item?.header ?? "";
  const name = header !== "" ? header : String(p.index + 1);
  if (item && (item.options ?? []).length === 0)
    return t("lib.questions.errors.unanswered_text", { question: name });
  return t("lib.questions.errors.unanswered", { question: name });
}

export function answerBody(q: TaskQuestion, draft: QuestionDraft): AnswerBody {
  const answers = questionItems(q).map((item, i) => {
    const offered = new Set((item.options ?? []).map((o) => o.label));
    const a: QuestionAnswer = {
      question_index: i,
      selected: (draft.selected[i] ?? []).filter((l) => offered.has(l)),
    };
    const other = allowsOther(item) ? (draft.other[i] ?? "").trim() : "";
    if (other) a.other = other;
    return a;
  });
  const note = draft.note.trim();
  return note ? { answers, note } : { answers };
}

export function recordedAnswer(q: TaskQuestion): AnswerBody {
  const a = q.answers;
  if (Array.isArray(a)) return { answers: a, note: q.note ?? "" };
  if (a && Array.isArray(a.answers)) return { answers: a.answers, note: a.note ?? q.note ?? "" };
  return { answers: [], note: q.note ?? "" };
}

export function questionSig(q: TaskQuestion): string {
  return `${q.id}:${q.status}:${q.answered_at ?? ""}:${q.delivery ?? ""}:${q.provisional_default ? "p" : ""}`;
}

export function questionFormHTML(q: TaskQuestion, draft: QuestionDraft): string {
  const itemHTML = (item: QuestionItem, i: number) => {
    const multi = !!item.multi_select;
    const options = item.options ?? [];
    const picked = draft.selected[i] ?? [];
    const cards = options
      .map((o) =>
        checkHTML({
          type: multi ? "checkbox" : "radio",
          card: true,
          name: `q-${q.id}-${i}`,
          value: o.label,
          label: o.label,
          ...(o.description ? { hint: o.description } : {}),
          checked: picked.includes(o.label),
          inputAttrs: { "data-q-opt": String(i) },
        }),
      )
      .join("");
    const other = allowsOther(item)
      ? inputHTML({
          attrs: {
            "data-q-other": i,
            "aria-label": options.length ? t("lib.questions.other_placeholder") : item.question,
            placeholder: options.length
              ? t("lib.questions.other_placeholder")
              : t("lib.questions.answer_placeholder"),
            value: draft.other[i] ?? "",
          },
        })
      : "";
    const header = item.header ? `${tagHTML(item.header, { size: "sm" })} ` : "";
    const hint = multi
      ? ` ${noteHTML({ tag: "span", size: "xs", text: t("lib.questions.pick_many") })}`
      : "";
    return formSectionHTML({
      legendHTML: `${header}${esc(item.question)}${hint}`,
      bodyHTML: cards + other,
    });
  };

  const said = (label: string, text: string) =>
    noteHTML({ html: `${esc(label)} <b>${esc(text)}</b>` });
  const fallback = q.provisional_default
    ? said(t("lib.questions.provisional_label"), q.provisional_default)
    : !isBlocking(q) && q.payload?.default
      ? said(t("lib.questions.default_label"), q.payload.default)
      : "";
  const secret = q.payload?.needs_credential
    ? noteHTML({
        tone: "warn",
        html: `${esc(t("lib.questions.secret_warning"))} <a href="/credentials/">${esc(t("lib.questions.secret_link"))}</a>`,
        attrs: { "data-q-secret": true },
      })
    : "";
  const noteShown = !!draft.noteOpen || draft.note.trim() !== "";
  const addNote = `<div${attrsHTML({ hidden: noteShown })}>${buttonHTML({
    label: t("lib.questions.note_add"),
    variant: "link",
    attrs: { "data-q-note-add": q.id },
  })}</div>`;
  const note = textareaHTML({
    value: draft.note,
    attrs: {
      "data-q-note": true,
      rows: 2,
      "aria-label": t("lib.questions.note_placeholder"),
      placeholder: t("lib.questions.note_placeholder"),
      hidden: !noteShown,
    },
  });
  const context = q.payload?.context
    ? noteHTML({ tag: "div", tone: "neutral", cls: "q-context", text: q.payload.context })
    : "";
  return `<div class="q-form form-stack" data-question="${esc(q.id)}">
      ${context}
      ${questionItems(q).map(itemHTML).join("")}
      ${fallback}
      ${secret}${addNote}${note}
      ${fieldErrorHTML({ cls: "q-error" })}
      <div class="form-actions">
        ${buttonHTML({ label: t("lib.questions.submit"), size: "sm", variant: "primary", attrs: { "data-q-submit": q.id } })}
        ${buttonHTML({ label: t("lib.questions.cancel"), size: "sm", variant: "ghost", attrs: { "data-q-cancel": q.id } })}
      </div>
    </div>`;
}

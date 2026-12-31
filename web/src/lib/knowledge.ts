import { t } from "../i18n";
import { emptyStateHTML, fieldHTML, inputHTML, listRowHTML } from "./ui";

export interface KnowledgeDoc {
  name: string;
  description: string;
  body: string;
  updated_at?: string;
  updated_by?: string;
}

export interface KnowledgeView {
  rules: string;
  rules_max: number;
  rules_updated?: { at: string; by: string };
  docs: KnowledgeDoc[];
  slug: string;
  limits: { doc_bytes: number; description: number; docs: number };
}

const DOC_NAME = /^[a-z0-9][a-z0-9-]{0,33}$/;

export const validDocName = (name: string): boolean => DOC_NAME.test(name);

export const docSkillName = (slug: string, name: string): string => `project-${slug}-${name}`;

export const docPath = (name: string): string => `docs/${name}.md`;

export const RULES_PATH = "rules.md";

export function knowledgeBase(projectID: string): string {
  return `/projects/${encodeURIComponent(projectID)}/knowledge`;
}

export function rulesCount(text: string, max: number): { text: string; over: boolean } {
  const n = [...text.trim()].length;
  return { text: t("lib.knowledge.rules.count", { n, max }), over: n > max };
}

export function docRowsHTML(view: KnowledgeView): string {
  if (!view.docs.length) {
    return emptyStateHTML({
      size: "inline",
      icon: "tt-book",
      title: t("lib.knowledge.docs.empty_title"),
      body: t("lib.knowledge.docs.empty_body"),
    });
  }
  return view.docs
    .map((d) =>
      listRowHTML({
        as: "button",
        title: d.name,
        mono: true,
        meta: d.description,
        aside: docSkillName(view.slug, d.name),
        attrs: { "data-doc": d.name },
      }),
    )
    .join("");
}

export function docFieldsHTML(doc: KnowledgeDoc | null, maxDescription: number): string {
  const name = doc
    ? ""
    : fieldHTML({
        label: t("lib.knowledge.docs.name"),
        for: "kn-doc-name",
        help: t("lib.knowledge.docs.name_help"),
        helpId: "kn-doc-name-help",
        control: inputHTML({
          mono: true,
          attrs: {
            id: "kn-doc-name",
            autocomplete: "off",
            spellcheck: "false",
            maxlength: 34,
            "aria-describedby": "kn-doc-name-help",
          },
        }),
      });
  const description = fieldHTML({
    label: t("lib.knowledge.docs.description"),
    for: "kn-doc-desc",
    help: t("lib.knowledge.docs.description_help"),
    helpId: "kn-doc-desc-help",
    control: inputHTML({
      attrs: {
        id: "kn-doc-desc",
        maxlength: maxDescription,
        value: doc?.description ?? "",
        "aria-describedby": "kn-doc-desc-help",
      },
    }),
  });
  return `<div class="form-stack kn-doc-fields">${name}${description}</div>`;
}

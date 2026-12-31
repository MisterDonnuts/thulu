import { t } from "../i18n";
import {
  buttonHTML,
  cardClasses,
  checkGroupHTML,
  checkHTML,
  fieldHTML,
  formSectionHTML,
  inputHTML,
  noteHTML,
  selectHTML,
} from "./ui";

export interface RequiredApproval {
  key: string;
  label: string;
  task_types?: string[];
  reset_on_change?: boolean;
  required_checks?: boolean;
}

export const ON_CHANGES = ["resume", "kick_back", "stay"] as const;
export type OnChangesRequested = (typeof ON_CHANGES)[number];

export interface StageApprovals {
  required_approvals?: RequiredApproval[] | null;
  on_changes_requested?: string;
  changes_kick_back_to?: string;
}

export interface Named {
  id: string;
  label: string;
}

export interface ApprovalsPatch {
  required_approvals: RequiredApproval[];
  on_changes_requested: OnChangesRequested;
  changes_kick_back_to: string;
}

const KEY = /^[a-z0-9_]{1,32}$/;

export function approvalKeyFromLabel(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
}

export function onChangesOf(st: StageApprovals): OnChangesRequested {
  const v = st.on_changes_requested ?? "";
  return (ON_CHANGES as readonly string[]).includes(v) ? (v as OnChangesRequested) : "resume";
}

export function normalizeRequiredApprovals(rows: RequiredApproval[]): {
  rows: RequiredApproval[];
  problem: string | null;
} {
  const out: RequiredApproval[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const label = r.label.trim();
    const rawKey = r.key.trim();
    if (!label && !rawKey) continue;
    if (!label)
      return { rows: out, problem: t("lib.required_approvals.errors.label", { key: rawKey }) };
    const key = rawKey || approvalKeyFromLabel(label);
    if (!KEY.test(key))
      return { rows: out, problem: t("lib.required_approvals.errors.key", { key }) };
    if (seen.has(key))
      return { rows: out, problem: t("lib.required_approvals.errors.duplicate", { key }) };
    seen.add(key);
    const row: RequiredApproval = {
      key,
      label,
      task_types: [...new Set(r.task_types ?? [])].sort(),
      reset_on_change: r.reset_on_change !== false,
    };
    if (r.required_checks) row.required_checks = true;
    out.push(row);
  }
  return { rows: out, problem: null };
}

const ON_CHANGES_KEY: Record<OnChangesRequested, string> = {
  resume: "lib.required_approvals.on_changes.resume",
  kick_back: "lib.required_approvals.on_changes.kick_back",
  stay: "lib.required_approvals.on_changes.stay",
};

export function approvalsSummary(st: StageApprovals): string {
  return t("lib.required_approvals.summary", { count: (st.required_approvals ?? []).length });
}

export function approvalRowHTML(r: RequiredApproval, types: Named[]): string {
  const picked = new Set(r.task_types ?? []);
  const known = new Set(types.map((tt) => tt.id));
  const all = [
    ...types,
    ...[...picked].filter((id) => !known.has(id)).map((id) => ({ id, label: id })),
  ];
  const typeBoxes = all.map((tt) => ({
    label: tt.label,
    checked: picked.has(tt.id),
    inputAttrs: { "data-ra-type": tt.id },
  }));
  return `<div class="${cardClasses({ cls: "ra-row" })}" data-ra-row>
      <div class="ra-row-main">
        ${inputHTML({
          cls: "ra-label",
          attrs: {
            "data-ra": "label",
            value: r.label,
            placeholder: t("lib.required_approvals.label_placeholder"),
            "aria-label": t("lib.required_approvals.label_name"),
          },
        })}
        ${inputHTML({
          mono: true,
          cls: "ra-key",
          attrs: {
            "data-ra": "key",
            value: r.key,
            placeholder: t("lib.required_approvals.key_placeholder"),
            title: t("lib.required_approvals.key_title"),
            "aria-label": t("lib.required_approvals.key_name"),
          },
        })}
        ${buttonHTML({ label: t("common.buttons.remove"), variant: "ghost", size: "sm", attrs: { "data-ra-remove": true } })}
      </div>
      ${checkHTML({
        label: t("lib.required_approvals.reset"),
        checked: r.reset_on_change !== false,
        inputAttrs: { "data-ra": "reset" },
        attrs: { title: t("lib.required_approvals.reset_title") },
      })}
      ${checkHTML({
        label: t("lib.required_approvals.checks"),
        checked: !!r.required_checks,
        inputAttrs: { "data-ra": "checks" },
        attrs: { title: t("lib.required_approvals.checks_title") },
      })}
      ${
        all.length
          ? formSectionHTML({
              group: true,
              legend: t("lib.required_approvals.types"),
              bodyHTML: checkGroupHTML({
                layout: "grid",
                label: t("lib.required_approvals.types"),
                items: typeBoxes,
              }),
              attrs: { title: t("lib.required_approvals.types_title") },
            })
          : ""
      }
    </div>`;
}

export function approvalRowEl(r: RequiredApproval, types: Named[]): HTMLElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = approvalRowHTML(r, types);
  return tpl.content.firstElementChild as HTMLElement;
}

export function approvalsEditorHTML(
  st: StageApprovals,
  types: Named[],
  earlier: Named[],
  addLock = "",
): string {
  const rows = (st.required_approvals ?? []).map((r) => approvalRowHTML(r, types)).join("");
  const mode = onChangesOf(st);
  return `${noteHTML({ text: t("lib.required_approvals.intro") })}
    <div class="ra-rows" data-ra-rows>${rows}</div>
    <div class="ra-add">${buttonHTML({
      label: t("lib.required_approvals.add"),
      size: "sm",
      disabled: addLock !== "",
      attrs: { "data-ra-add": true, "aria-describedby": "ra-add-lock" },
    })}</div>
    ${noteHTML({ id: "ra-add-lock", text: addLock, attrs: { "data-ra-add-lock": true, hidden: !addLock } })}
    ${fieldHTML({
      label: t("lib.required_approvals.on_changes_label"),
      for: "ra-on-changes",
      control: selectHTML({
        value: mode,
        options: ON_CHANGES.map((m) => ({ value: m, label: t(ON_CHANGES_KEY[m]) })),
        attrs: {
          id: "ra-on-changes",
          "data-ra": "on_changes",
          title: t("lib.required_approvals.on_changes_title"),
        },
      }),
    })}
    ${fieldHTML({
      label: t("lib.required_approvals.kick_back_to"),
      for: "ra-kick-back-to",
      control: selectHTML({
        value: st.changes_kick_back_to ?? "",
        options: [
          { value: "", label: "—" },
          ...earlier.map((s) => ({ value: s.id, label: s.label })),
        ],
        attrs: { id: "ra-kick-back-to", "data-ra": "kick_back_to" },
      }),
      attrs: { "data-ra-kick": true, hidden: mode !== "kick_back" },
    })}`;
}

export function readApprovalsEditor(root: ParentNode): {
  rows: RequiredApproval[];
  on_changes_requested: OnChangesRequested;
  changes_kick_back_to: string;
} {
  const rows = [...root.querySelectorAll<HTMLElement>("[data-ra-row]")].map((row) => ({
    key: row.querySelector<HTMLInputElement>('[data-ra="key"]')?.value ?? "",
    label: row.querySelector<HTMLInputElement>('[data-ra="label"]')?.value ?? "",
    reset_on_change: row.querySelector<HTMLInputElement>('[data-ra="reset"]')?.checked ?? true,
    required_checks: row.querySelector<HTMLInputElement>('[data-ra="checks"]')?.checked ?? false,
    task_types: [...row.querySelectorAll<HTMLInputElement>("[data-ra-type]")]
      .filter((cb) => cb.checked)
      .map((cb) => cb.dataset.raType ?? ""),
  }));
  const mode = root.querySelector<HTMLSelectElement>('[data-ra="on_changes"]')?.value ?? "";
  const on_changes_requested = (ON_CHANGES as readonly string[]).includes(mode)
    ? (mode as OnChangesRequested)
    : "resume";
  const kick = root.querySelector<HTMLSelectElement>('[data-ra="kick_back_to"]')?.value ?? "";
  return {
    rows,
    on_changes_requested,
    changes_kick_back_to: on_changes_requested === "kick_back" ? kick : "",
  };
}

export function approvalsPatch(root: ParentNode): ApprovalsPatch | { problem: string } {
  const read = readApprovalsEditor(root);
  const { rows, problem } = normalizeRequiredApprovals(read.rows);
  if (problem) return { problem };
  return {
    required_approvals: rows,
    on_changes_requested: read.on_changes_requested,
    changes_kick_back_to: read.changes_kick_back_to,
  };
}

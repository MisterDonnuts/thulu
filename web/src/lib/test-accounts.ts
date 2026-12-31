import { t } from "../i18n";
import { api } from "./api";
import { envLabel, normalizeSecretName, permission, reasonLabel } from "./evidence-view";
import type { Environment } from "./tests-api";
import { buttonHTML } from "./ui/button";
import { checkGroupHTML } from "./ui/check";
import { confirmDialog } from "./ui/confirm";
import { inputHTML } from "./ui/control";
import { esc } from "./ui/dom";
import {
  clearFormErrors,
  fieldHTML,
  formErrorHTML,
  formSectionHTML,
  setFieldError,
  setFormError,
} from "./ui/form";
import { bindModal, modalEl } from "./ui/modal";
import { noteHTML } from "./ui/note";
import { secretRowHTML } from "./ui/secret";

export interface TestAccount {
  id: string;
  workspace_id: string;
  name: string;
  prefix: string;
  fields: string[];
  secret_names: string[];
  environment_ids: string[];
  created_by: string;
  created_at: string;
  updated_at: string;
}

export const ACCOUNT_FIELD = /^[A-Z][A-Z0-9_]{0,19}$/;
const MAX_NAME = 80;
const MAX_PREFIX = 20;
const DEFAULT_FIELDS = ["EMAIL", "PASSWORD"];

export function listTestAccounts(): Promise<TestAccount[]> {
  return api
    .get<{ accounts: TestAccount[] | null }>("/evidence/accounts")
    .then((r) => r.accounts ?? []);
}

export function accountPrefix(name: string): string {
  const plain = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
  let p = plain
    .trim()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (p && !/^[A-Z]/.test(p)) p = `ACCOUNT_${p}`;
  if (p.length > MAX_PREFIX) p = p.slice(0, MAX_PREFIX).replace(/_+$/, "");
  return p;
}

export function plainField(key: string): boolean {
  return /^(EMAIL|USER|USERNAME|LOGIN|MAIL|DOCUMENT|PHONE)$/.test(key);
}

export function accountsOn(
  accounts: readonly TestAccount[],
  envIds: readonly string[],
): TestAccount[] {
  const want = new Set(envIds);
  return accounts.filter((a) => a.environment_ids.some((id) => want.has(id)));
}

interface FieldRow {
  uid: number;
  key: string;
  existing: boolean;
  op: "keep" | "replace" | "remove";
  value: string;
}

export interface AccountModalOpts {
  account?: TestAccount | null;
  envs: readonly Environment[];
  preselect?: readonly string[];
  name?: string;
  canWrite: boolean;
  onSaved: (account: TestAccount | null) => void;
  toast?: (msg: string) => void;
}

const ID = "test-account-modal";

function envGroups(envs: readonly Environment[]): Array<{ project: string; envs: Environment[] }> {
  const out: Array<{ project: string; envs: Environment[] }> = [];
  for (const e of envs) {
    const project = e.project_name || t("lib.test_accounts.no_project");
    const g = out.find((x) => x.project === project);
    if (g) g.envs.push(e);
    else out.push({ project, envs: [e] });
  }
  return out;
}

export function envChecksHTML(
  envs: readonly Environment[],
  chosen: ReadonlySet<string>,
  linked: ReadonlySet<string>,
  canWrite: boolean,
): string {
  if (!envs.length) return noteHTML({ text: t("lib.test_accounts.no_envs"), tone: "neutral" });
  return envGroups(envs)
    .map((g, i) => {
      const id = `ta-env-group-${i}`;
      const items = g.envs.map((e) => {
        const p = permission(e, "secrets");
        const locked = !canWrite || !p.allowed;
        return {
          value: e.id,
          label: envLabel(e),
          hint: e.is_production ? t("lib.test_accounts.production") : undefined,
          checked: chosen.has(e.id),
          disabled: locked,
          reason: locked && canWrite ? reasonLabel(p.reason) : undefined,
          attrs: { "data-ta-linked": linked.has(e.id) ? "1" : undefined },
        };
      });
      return (
        noteHTML({ id, text: g.project, size: "xs", strong: true }) +
        checkGroupHTML({ name: "ta-env", labelledBy: id, items })
      );
    })
    .join("");
}

export function fieldRowHTML(row: FieldRow, readOnly: boolean): string {
  const btn = (act: string, label: string, variant: "ghost" | "danger" = "ghost") =>
    readOnly ? "" : buttonHTML({ label, variant, size: "sm", attrs: { "data-ta-act": act } });
  const attrs = { "data-uid": String(row.uid) };
  const type = plainField(row.key) ? "text" : "password";
  const valueField = {
    type,
    value: row.value,
    label: t("lib.test_accounts.field_value_aria", { name: row.key || "?" }),
    attrs: { "data-f": "value", spellcheck: "false" },
  } as const;
  if (!row.existing)
    return secretRowHTML({
      attrs,
      nameField: {
        label: t("lib.test_accounts.field_key"),
        value: row.key,
        placeholder: t("lib.test_accounts.field_key_placeholder"),
        attrs: { "data-f": "key" },
      },
      valueField: {
        ...valueField,
        placeholder: t("lib.test_accounts.field_value_placeholder"),
      },
      actionsHTML: btn("drop", t("lib.test_accounts.field_drop")),
    });
  if (row.op === "replace")
    return secretRowHTML({
      attrs,
      name: row.key,
      valueField: {
        ...valueField,
        placeholder: t("lib.test_accounts.field_new_value"),
      },
      actionsHTML: btn("keep", t("common.buttons.cancel")),
    });
  if (row.op === "remove")
    return secretRowHTML({
      attrs,
      name: row.key,
      status: t("lib.test_accounts.field_removing"),
      removing: true,
      actionsHTML: btn("keep", t("lib.test_accounts.field_undo")),
    });
  return secretRowHTML({
    attrs,
    name: row.key,
    status: t("lib.test_accounts.field_saved"),
    actionsHTML:
      btn("replace", t("lib.test_accounts.field_replace")) +
      btn("remove", t("lib.test_accounts.field_remove"), "danger"),
  });
}

export function accountBody(
  account: TestAccount | null,
  name: string,
  rows: readonly FieldRow[],
  envIds: readonly string[] | null,
): { body: Record<string, unknown>; badKey: FieldRow | null; emptyValue: FieldRow | null } {
  const fields: Record<string, string | null> = {};
  let badKey: FieldRow | null = null;
  let emptyValue: FieldRow | null = null;
  for (const r of rows) {
    if (r.existing) {
      if (r.op === "remove") fields[r.key] = null;
      else if (r.op === "replace" && r.value) fields[r.key] = r.value;
      continue;
    }
    if (!r.key && !r.value) continue;
    if (!ACCOUNT_FIELD.test(r.key)) {
      badKey ??= r;
      continue;
    }
    if (!r.value) {
      emptyValue ??= r;
      continue;
    }
    fields[r.key] = r.value;
  }
  const body: Record<string, unknown> = { name: name.trim() };
  if (envIds) body.environment_ids = [...envIds];
  if (!account || Object.keys(fields).length) body.fields = fields;
  return { body, badKey, emptyValue };
}

export function namesPreview(prefix: string, rows: readonly FieldRow[]): string[] {
  if (!prefix) return [];
  return rows
    .filter((r) => r.key && !(r.existing && r.op === "remove"))
    .map((r) => `${prefix}_${r.key}`);
}

export function openAccountModal(o: AccountModalOpts): void {
  document.getElementById(ID)?.remove();
  const acc = o.account ?? null;
  let uid = 0;
  const rows: FieldRow[] = acc
    ? acc.fields.map((k) => ({ uid: ++uid, key: k, existing: true, op: "keep", value: "" }))
    : DEFAULT_FIELDS.map((k) => ({ uid: ++uid, key: k, existing: false, op: "keep", value: "" }));
  const linked = new Set(acc?.environment_ids ?? []);
  const chosen = new Set(acc ? acc.environment_ids : (o.preselect ?? []));
  const readOnly = !o.canWrite;
  const lockedEnv = acc
    ? o.envs.find((e) => linked.has(e.id) && !permission(e, "secrets").allowed)
    : undefined;
  const valuesLocked = readOnly || Boolean(lockedEnv);

  const nameField = fieldHTML({
    label: t("lib.test_accounts.name"),
    for: "ta-name",
    help: t("lib.test_accounts.name_help"),
    errorId: "ta-name-error",
    control: inputHTML({
      attrs: {
        id: "ta-name",
        maxlength: MAX_NAME,
        autocomplete: "off",
        value: acc?.name ?? o.name ?? "",
        placeholder: t("lib.test_accounts.name_placeholder"),
        disabled: readOnly,
      },
    }),
  });
  const fields = formSectionHTML({
    group: true,
    legend: t("lib.test_accounts.fields"),
    bodyHTML:
      `<div class="secret-list" id="ta-fields"></div>` +
      `<p class="field-help" id="ta-names"></p>` +
      (lockedEnv
        ? `<p class="field-warn">${esc(t("lib.test_accounts.values_locked", { env: envLabel(lockedEnv), reason: reasonLabel(permission(lockedEnv, "secrets").reason) }))}</p>`
        : "") +
      (valuesLocked
        ? ""
        : `<div class="form-actions">${buttonHTML({
            label: t("lib.test_accounts.add_field"),
            icon: "plus",
            size: "sm",
            attrs: { "data-ta-add": "" },
          })}</div>`),
  });
  const envs = formSectionHTML({
    group: true,
    legend: t("lib.test_accounts.envs"),
    bodyHTML:
      `<p class="field-help">${esc(t("lib.test_accounts.envs_help"))}</p>` +
      `<div class="ta-envs" id="ta-envs">${envChecksHTML(o.envs, chosen, linked, o.canWrite && !lockedEnv)}</div>`,
  });
  const body =
    `<form id="ta-form" class="form-stack" novalidate>${nameField}${fields}${envs}` +
    `${formErrorHTML({ id: "ta-error" })}</form>`;

  const overlay = modalEl({
    id: ID,
    title: acc ? t("lib.test_accounts.edit_title") : t("lib.test_accounts.new_title"),
    icon: "tt-shield",
    size: "md",
    closable: true,
    lede: t("lib.test_accounts.lede"),
    bodyHTML: body,
    actionsStartHTML:
      acc && !valuesLocked
        ? buttonHTML({
            label: t("lib.test_accounts.delete"),
            variant: "danger",
            attrs: { "data-ta-delete": "" },
          })
        : undefined,
    cancel: true,
    primary: readOnly
      ? undefined
      : {
          label: acc ? t("lib.test_accounts.save") : t("lib.test_accounts.create"),
          type: "submit",
          form: "ta-form",
          id: "ta-submit",
        },
  });
  const modal = bindModal(overlay, { onClose: () => overlay.remove() });
  const $ = <T extends HTMLElement>(sel: string) => overlay.querySelector(sel) as T;
  const form = $<HTMLFormElement>("#ta-form");
  const nameInput = $<HTMLInputElement>("#ta-name");
  const errBox = $<HTMLElement>("#ta-error");

  const prefix = () => acc?.prefix ?? accountPrefix(nameInput.value);
  function paintFields(): void {
    $("#ta-fields").innerHTML = rows.map((r) => fieldRowHTML(r, valuesLocked)).join("");
    paintNames();
  }
  function paintNames(): void {
    const names = namesPreview(prefix(), rows);
    $("#ta-names").textContent = names.length
      ? t("lib.test_accounts.names_preview", { names: names.join(", ") })
      : t("lib.test_accounts.names_pending");
  }
  const rowOf = (el: HTMLElement) =>
    rows.find((r) => String(r.uid) === el.closest<HTMLElement>("[data-uid]")?.dataset.uid);

  form.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el === nameInput) {
      paintNames();
      return;
    }
    const row = rowOf(el);
    if (!row) return;
    if (el.dataset.f === "key") {
      row.key = normalizeSecretName(el.value).slice(0, 20);
      const value = el.parentElement?.querySelector<HTMLInputElement>('[data-f="value"]');
      if (value) value.type = plainField(row.key) ? "text" : "password";
      paintNames();
    } else if (el.dataset.f === "value") row.value = el.value;
  });
  form.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.f === "key") el.value = rowOf(el)?.key ?? el.value;
  });
  overlay.addEventListener("click", (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("[data-ta-add]")) {
      rows.push({ uid: ++uid, key: "", existing: false, op: "keep", value: "" });
      paintFields();
      overlay.querySelector<HTMLInputElement>(`[data-uid="${uid}"] [data-f="key"]`)?.focus();
      return;
    }
    const act = el.closest<HTMLElement>("[data-ta-act]")?.dataset.taAct;
    if (act) {
      const row = rowOf(el);
      if (!row) return;
      if (act === "drop") rows.splice(rows.indexOf(row), 1);
      else {
        row.op = act as FieldRow["op"];
        row.value = "";
      }
      paintFields();
      if (act === "replace")
        overlay
          .querySelector<HTMLInputElement>(`[data-uid="${row.uid}"] [data-f="value"]`)
          ?.focus();
      return;
    }
    if (el.closest("[data-ta-delete]") && acc) void remove(acc);
  });

  async function remove(a: TestAccount): Promise<void> {
    const ok = await confirmDialog({
      title: t("lib.test_accounts.delete_title", { name: a.name }),
      message: t("lib.test_accounts.delete_body", { names: a.secret_names.join(", ") }),
      confirmLabel: t("lib.test_accounts.delete"),
      danger: true,
      action: () => api.del(`/evidence/accounts/${encodeURIComponent(a.id)}`),
    });
    if (!ok) return;
    modal.close(true);
    o.toast?.(t("lib.test_accounts.deleted", { name: a.name }));
    o.onSaved(null);
  }

  let busy = false;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy || readOnly) return;
    clearFormErrors(form);
    setFormError(errBox, "");
    const name = nameInput.value.trim();
    if (!name) {
      setFieldError(nameInput, t("lib.test_accounts.name_required"), { focus: true });
      return;
    }
    if (!acc && !accountPrefix(name)) {
      setFieldError(nameInput, t("lib.test_accounts.name_no_letters"), { focus: true });
      return;
    }
    const shown = new Set(o.envs.map((e) => e.id));
    const envIds = [
      ...Array.from(form.querySelectorAll<HTMLInputElement>('input[name="ta-env"]'))
        .filter((c) => c.checked)
        .map((c) => c.value),
      ...[...linked].filter((id) => !shown.has(id)),
    ];
    const { body, badKey, emptyValue } = accountBody(acc, name, rows, valuesLocked ? null : envIds);
    if (badKey || emptyValue) {
      const r = (badKey ?? emptyValue) as FieldRow;
      const input = overlay.querySelector<HTMLInputElement>(
        `[data-uid="${r.uid}"] [data-f="${badKey ? "key" : "value"}"]`,
      );
      setFormError(
        errBox,
        badKey
          ? t("lib.test_accounts.field_key_invalid", { name: r.key || "?" })
          : t("lib.test_accounts.field_value_required", { name: r.key }),
      );
      input?.focus();
      return;
    }
    if (!acc && !Object.keys(body.fields as Record<string, string>).length) {
      setFormError(errBox, t("lib.test_accounts.fields_required"));
      return;
    }
    busy = true;
    const btn = overlay.querySelector<HTMLButtonElement>("#ta-submit");
    if (btn) btn.disabled = true;
    const req = acc
      ? api.patch<TestAccount>(`/evidence/accounts/${encodeURIComponent(acc.id)}`, body)
      : api.post<TestAccount>("/evidence/accounts", body);
    req
      .then((saved) => {
        modal.close(true);
        o.toast?.(
          acc
            ? t("lib.test_accounts.saved", { name: saved.name })
            : t("lib.test_accounts.created", { name: saved.name }),
        );
        o.onSaved(saved);
      })
      .catch((err: unknown) => {
        setFormError(
          errBox,
          err instanceof Error && err.message ? err.message : t("lib.test_accounts.save_failed"),
        );
      })
      .finally(() => {
        busy = false;
        if (btn) btn.disabled = false;
      });
  });

  paintFields();
  modal.open(acc ? null : nameInput);
}

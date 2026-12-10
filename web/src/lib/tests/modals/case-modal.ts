// "Editar pasos" (#case-modal in tests.astro): a library case's title, description, steps, expected
// result and the production flag.

import { t } from "../../../i18n";
import { bindModal } from "../../modal";
import { patchCase, type Case, type CasePatch } from "../../tests-api";
import { clearFormErrors, setFieldError, setFormError } from "../../ui/form";
import type { ToastKind } from "../context";
import { errorText } from "../view-state";

interface CaseBinding {
  modal: ReturnType<typeof bindModal>;
  editing: Case | null;
  onSaved: (c: Case) => void;
  toast: (msg: string, kind?: ToastKind) => void;
}

const bound = new WeakMap<HTMLElement, CaseBinding>();

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

async function save(b: CaseBinding): Promise<void> {
  const c = b.editing;
  if (!c) return;
  const form = $<HTMLFormElement>("case-form");
  const title = $<HTMLInputElement>("cf-title");
  clearFormErrors(form);
  if (!title.value.trim()) {
    setFieldError(title, t("evidence.case_form.title_required"), { focus: true });
    return;
  }
  const body: CasePatch = {
    title: title.value.trim(),
    description: $<HTMLTextAreaElement>("cf-description").value,
    steps: $<HTMLTextAreaElement>("cf-steps").value,
    expected: $<HTMLTextAreaElement>("cf-expected").value,
  };
  // Sent only when it changes: the daemon takes it from a signed-in person, never from a key.
  const safe = $<HTMLInputElement>("cf-safe").checked;
  if (safe !== Boolean(c.safe_for_prod)) body.safe_for_prod = safe;
  const btn = $<HTMLButtonElement>("cf-save");
  const was = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = t("evidence.saving");
  try {
    const saved = await patchCase(c.key, body);
    b.modal.close(true);
    b.toast(t("evidence.case_form.saved", { key: c.key }), "ok");
    b.onSaved(saved);
  } catch (err) {
    setFormError($("cf-error"), errorText(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = was;
  }
}

function binding(overlay: HTMLElement): CaseBinding {
  const known = bound.get(overlay);
  if (known) return known;
  const b: CaseBinding = {
    modal: bindModal(overlay),
    editing: null,
    onSaved: () => undefined,
    toast: () => undefined,
  };
  $<HTMLFormElement>("case-form").addEventListener("submit", (e) => {
    e.preventDefault();
    void save(b);
  });
  bound.set(overlay, b);
  return b;
}

export function openCaseModal(
  c: Case,
  o: { onSaved: (c: Case) => void; toast: (msg: string, kind?: ToastKind) => void },
): void {
  const overlay = document.getElementById("case-modal");
  if (!overlay) return;
  const b = binding(overlay);
  b.editing = c;
  b.onSaved = o.onSaved;
  b.toast = o.toast;
  $<HTMLInputElement>("cf-title").value = c.title;
  $<HTMLTextAreaElement>("cf-description").value = c.description;
  $<HTMLTextAreaElement>("cf-steps").value = c.steps;
  $<HTMLTextAreaElement>("cf-expected").value = c.expected;
  $<HTMLInputElement>("cf-safe").checked = Boolean(c.safe_for_prod);
  clearFormErrors($("case-form"));
  b.modal.open($("cf-title"));
}

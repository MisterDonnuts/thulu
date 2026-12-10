// The environment form (#env-modal in tests.astro), moved from the old Evidence page. Schedules and
// the deploy trigger moved to Colecciones: the form links there instead of editing them.

import { t } from "../../../i18n";
import { api } from "../../api";
import { apiBase } from "../../auth";
import {
  ENV_SLUG,
  SECRET_NAME,
  ciHookCurl,
  envKind,
  envLabel,
  isHttpURL,
  normalizeSecretName,
  parseHosts,
  permission,
  reasonLabel,
  slugify,
  unwrap,
} from "../../evidence-view";
import { bindModal } from "../../modal";
import type { Environment, Permission } from "../../tests-api";
import { buttonHTML } from "../../ui/button";
import { esc } from "../../ui/dom";
import { clearFormErrors, setFieldError, setFormError } from "../../ui/form";
import type { ToastKind } from "../context";
import { routeURL } from "../router";
import { errorText } from "../view-state";

interface LoginRow {
  uid: number;
  name: string;
  existing: boolean;
  op: "keep" | "replace" | "remove";
  value: string;
}

type Kind = "project" | "standalone" | "sandbox";

export interface EnvModalCtx {
  projectId: string; // "none" for workspace environments
  projectName: string;
  canWrite: boolean;
  canAdmin: boolean;
  toast: (msg: string, kind?: ToastKind) => void;
  onSaved: () => void;
}

interface EnvBinding {
  modal: ReturnType<typeof bindModal>;
  editing: Environment | null;
  kind: Kind;
  slugTouched: boolean;
  canEdit: boolean;
  canSecrets: boolean;
  logins: LoginRow[];
  seq: number;
  ctx: EnvModalCtx | null;
}

const bound = new WeakMap<HTMLElement, EnvBinding>();

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const fieldOf = (el: HTMLElement): HTMLElement => el.closest<HTMLElement>(".field") ?? el;
const kindRadios = (): HTMLInputElement[] =>
  Array.from(document.querySelectorAll<HTMLInputElement>('input[name="ef-kind"]'));

function setOff(btn: HTMLButtonElement, p: Permission): void {
  btn.disabled = !p.allowed;
  if (p.allowed) btn.removeAttribute("title");
  else btn.title = reasonLabel(p.reason);
}

export function loginRowHTML(row: LoginRow, readOnly: boolean): string {
  const uid = String(row.uid);
  const btn = (act: string, label: string, variant: "ghost" | "danger" = "ghost") =>
    readOnly ? "" : buttonHTML({ label, variant, size: "sm", attrs: { "data-l-act": act } });
  if (!row.existing)
    return (
      `<div class="ev-login" data-uid="${uid}">` +
      `<input class="mono" data-f="name" value="${esc(row.name)}" placeholder="${esc(t("evidence.env_form.login_name_placeholder"))}" aria-label="${esc(t("evidence.env_form.login_name"))}" autocomplete="off" spellcheck="false" />` +
      `<input type="password" data-f="value" value="${esc(row.value)}" placeholder="${esc(t("evidence.env_form.login_value_placeholder"))}" aria-label="${esc(t("evidence.env_form.login_value"))}" autocomplete="new-password" />` +
      `<span class="ev-login-btns">${btn("drop", t("evidence.env_form.login_drop"))}</span></div>`
    );
  const name = `<span class="ev-login-name">${esc(row.name)}</span>`;
  if (row.op === "replace")
    return (
      `<div class="ev-login" data-uid="${uid}">${name}` +
      `<input type="password" data-f="value" value="${esc(row.value)}" placeholder="${esc(t("evidence.env_form.login_new_value"))}" aria-label="${esc(t("evidence.env_form.login_new_value_aria", { name: row.name }))}" autocomplete="new-password" />` +
      `<span class="ev-login-btns">${btn("keep", t("common.buttons.cancel"))}</span></div>`
    );
  if (row.op === "remove")
    return (
      `<div class="ev-login ev-login-gone" data-uid="${uid}">${name}` +
      `<span class="ev-login-set">${esc(t("evidence.env_form.login_removing"))}</span>` +
      `<span class="ev-login-btns">${btn("keep", t("evidence.env_form.login_undo"))}</span></div>`
    );
  return (
    `<div class="ev-login" data-uid="${uid}">${name}` +
    `<span class="ev-login-set">${esc(t("evidence.env_form.login_set"))}</span>` +
    `<span class="ev-login-btns">${btn("replace", t("evidence.env_form.login_replace"))}${btn("remove", t("evidence.env_form.login_remove"), "danger")}</span></div>`
  );
}

function renderLogins(b: EnvBinding): void {
  $("ef-logins").innerHTML = b.logins.map((r) => loginRowHTML(r, !b.canSecrets)).join("");
}

function syncProd(b: EnvBinding): void {
  const env = b.editing;
  const prod = $<HTMLInputElement>("ef-prod");
  const hint = document.getElementById("ef-prod-hint");
  if (hint) hint.hidden = false;
  if (env?.is_production && !b.canEdit) {
    prod.disabled = true;
    if (hint) hint.hidden = true;
    return;
  }
  let p: Permission;
  if (!env) p = { allowed: Boolean(b.ctx?.canAdmin), reason: "production" };
  else if (envKind(env) === "project") {
    prod.disabled = true;
    const href = `/project/?id=${encodeURIComponent(env.project_id)}#environments`;
    if (hint)
      hint.innerHTML = b.ctx?.canAdmin
        ? `${esc(t("evidence.env_form.production_on_project"))} <a class="ev-link" href="${esc(href)}">${esc(t("evidence.envs.open_project"))}</a>`
        : esc(t("evidence.env_form.production_on_project_ask"));
    return;
  } else p = { allowed: Boolean(b.ctx?.canAdmin), reason: "production" };
  prod.disabled = !b.canEdit || !p.allowed;
  if (hint)
    hint.textContent =
      !p.allowed && p.reason ? reasonLabel(p.reason) : t("evidence.env_form.production_hint");
}

function syncKind(b: EnvBinding): void {
  const kind = b.kind;
  $("ef-project-row").hidden = true;
  $("ef-sandbox-lead").hidden = kind !== "sandbox";
  $("ef-name-row").hidden = kind === "sandbox";
  fieldOf($("ef-slug")).hidden = kind !== "project";
  $("ef-url-row").hidden = kind === "sandbox";
  $("ef-schedules").hidden = kind === "sandbox";
  $("ef-hook-section").hidden = kind === "sandbox";
  const env = b.editing;
  $("ef-delete-note").hidden = !(env && kind === "project");
  if (env?.project_id)
    $<HTMLAnchorElement>("ef-delete-link").href =
      `/project/?id=${encodeURIComponent(env.project_id)}#environments`;
  syncProd(b);
}

function showError(msg: string): void {
  const err = $("ef-error");
  setFormError(err, msg);
  err.scrollIntoView({ block: "nearest" });
}

function fieldError(control: HTMLElement, msg: string, focus: boolean): boolean {
  setFieldError(control, msg, { focus });
  return Boolean(msg);
}

async function save(b: EnvBinding): Promise<void> {
  if (!b.canEdit || !b.ctx) return;
  const ctx = b.ctx;
  const kind = b.kind;
  const was = b.editing;
  const nameEl = $<HTMLInputElement>("ef-name");
  const slugEl = $<HTMLInputElement>("ef-slug");
  const urlEl = $<HTMLInputElement>("ef-url");
  const name = nameEl.value.trim();
  const slug = slugify(slugEl.value);
  const url = urlEl.value.trim();
  let bad = false;
  if (kind !== "sandbox") {
    bad = fieldError(nameEl, name ? "" : t("evidence.env_form.name_required"), true);
    if (kind === "project" && !was)
      bad =
        fieldError(slugEl, ENV_SLUG.test(slug) ? "" : t("evidence.env_form.slug_invalid"), !bad) ||
        bad;
    const urlOK = isHttpURL(url) || (kind === "project" && url === "");
    bad = fieldError(urlEl, urlOK ? "" : t("evidence.env_form.url_invalid"), !bad) || bad;
  }
  const secrets: Record<string, string | null> = {};
  for (const row of b.logins) {
    if (row.existing && row.op === "remove") secrets[row.name] = null;
    else if (row.existing && row.op === "replace" && row.value) secrets[row.name] = row.value;
    else if (!row.existing) {
      const n = normalizeSecretName(row.name);
      if (!n && !row.value) continue;
      if (!SECRET_NAME.test(n) || !row.value) {
        showError(t("evidence.env_form.login_invalid"));
        return;
      }
      secrets[n] = row.value;
    }
  }
  if (bad) return;
  const hosts = parseHosts($<HTMLTextAreaElement>("ef-hosts").value);
  const prod = $<HTMLInputElement>("ef-prod").checked;
  let body: Record<string, unknown>;
  if (kind === "sandbox") body = { allowed_hosts: hosts };
  else if (kind === "project")
    body = was
      ? { display_name: name, base_url: url, allowed_hosts: hosts }
      : {
          project_id: ctx.projectId,
          name: slug,
          display_name: name,
          base_url: url,
          is_production: prod,
          allowed_hosts: hosts,
        };
  else {
    body = { name, base_url: url, allowed_hosts: hosts };
    if (!was ? prod : prod !== Boolean(was.is_production)) body.is_production = prod;
  }
  const shown = kind === "sandbox" ? t("evidence.sandbox.name") : name;
  const btn = $<HTMLButtonElement>("ef-save");
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = t("evidence.saving");
  setFormError($("ef-error"), "");
  try {
    const r = was
      ? await api.patch<unknown>(`/evidence/environments/${encodeURIComponent(was.id)}`, body)
      : await api.post<unknown>("/evidence/environments", body);
    const saved = unwrap<Environment>(r, "environment");
    const id = saved.id || (was?.id ?? "");
    if (Object.keys(secrets).length && id && b.canSecrets) {
      try {
        await api.put(`/evidence/environments/${encodeURIComponent(id)}/secrets`, secrets);
      } catch (err) {
        b.editing = { ...(was ?? saved), ...saved, id };
        showError(t("evidence.errors.save_logins", { error: errorText(err) }));
        ctx.onSaved();
        return;
      }
    }
    b.modal.close(true);
    ctx.toast(
      was
        ? t("evidence.env_form.saved", { name: shown })
        : t("evidence.env_form.created", { name: shown }),
      "ok",
    );
    ctx.onSaved();
  } catch (err) {
    showError(errorText(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = label;
  }
}

function binding(overlay: HTMLElement): EnvBinding {
  const known = bound.get(overlay);
  if (known) return known;
  const b: EnvBinding = {
    modal: bindModal(overlay),
    editing: null,
    kind: "standalone",
    slugTouched: false,
    canEdit: true,
    canSecrets: true,
    logins: [],
    seq: 0,
    ctx: null,
  };
  const logins = $("ef-logins");
  const rowOf = (el: HTMLElement) =>
    b.logins.find((r) => String(r.uid) === el.closest<HTMLElement>("[data-uid]")?.dataset.uid);
  logins.addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement;
    const row = rowOf(input);
    if (!row) return;
    if (input.dataset.f === "name") row.name = input.value;
    if (input.dataset.f === "value") row.value = input.value;
  });
  logins.addEventListener("focusout", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.dataset.f !== "name") return;
    const row = rowOf(input);
    if (!row) return;
    row.name = normalizeSecretName(input.value);
    input.value = row.name;
  });
  logins.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-l-act]");
    const row = btn ? rowOf(btn) : undefined;
    if (!btn || !row) return;
    const act = btn.dataset.lAct;
    if (act === "drop") b.logins = b.logins.filter((r) => r !== row);
    else if (act === "replace" || act === "remove" || act === "keep") {
      row.op = act;
      row.value = "";
    }
    renderLogins(b);
    if (act === "replace")
      logins.querySelector<HTMLInputElement>(`[data-uid="${row.uid}"] input`)?.focus();
  });
  $("ef-login-add").addEventListener("click", () => {
    b.logins.push({ uid: ++b.seq, name: "", existing: false, op: "keep", value: "" });
    renderLogins(b);
    logins.querySelector<HTMLInputElement>(`[data-uid="${b.seq}"] input`)?.focus();
  });
  for (const r of kindRadios())
    r.addEventListener("change", () => {
      if (!r.checked) return;
      b.kind = r.value === "project" ? "project" : "standalone";
      syncKind(b);
    });
  const nameEl = $<HTMLInputElement>("ef-name");
  const slugEl = $<HTMLInputElement>("ef-slug");
  nameEl.addEventListener("input", () => {
    if (!b.slugTouched && !b.editing) slugEl.value = slugify(nameEl.value);
  });
  slugEl.addEventListener("input", () => {
    b.slugTouched = slugEl.value.trim() !== "";
  });
  slugEl.addEventListener("blur", () => {
    slugEl.value = slugify(slugEl.value);
  });
  $<HTMLFormElement>("env-form").addEventListener("submit", (e) => {
    e.preventDefault();
    void save(b);
  });
  bound.set(overlay, b);
  return b;
}

export function openEnvModal(env: Environment | null, ctx: EnvModalCtx): void {
  const overlay = document.getElementById("env-modal");
  if (!overlay) return;
  const b = binding(overlay);
  b.ctx = ctx;
  b.editing = env;
  const inProject = ctx.projectId !== "" && ctx.projectId !== "none";
  b.kind = env ? envKind(env) : inProject ? "project" : "standalone";
  const editPerm: Permission = env
    ? permission(env, "edit")
    : { allowed: ctx.canWrite, reason: "viewer" };
  b.canEdit = editPerm.allowed;
  b.canSecrets = env ? permission(env, "secrets").allowed : b.canEdit;
  const label = env ? envLabel(env) : "";
  const title = document.getElementById("env-modal-title");
  if (title)
    title.textContent = !env
      ? t("evidence.env_form.new_title")
      : envKind(env) === "sandbox"
        ? t("evidence.env_form.sandbox_title", { project: env.project_name })
        : b.canEdit
          ? t("evidence.env_form.edit_title", { name: label })
          : label;
  const limit = $("ef-limit");
  limit.hidden = b.canEdit;
  limit.textContent = b.canEdit ? "" : reasonLabel(editPerm.reason);
  $("ef-kind-row").hidden = Boolean(env) || !inProject;
  for (const r of kindRadios()) r.checked = r.value === b.kind;
  const project = $<HTMLSelectElement>("ef-project");
  project.replaceChildren(
    ...(inProject ? [new Option(ctx.projectName || ctx.projectId, ctx.projectId)] : []),
  );
  $<HTMLInputElement>("ef-name").value = env ? (envKind(env) === "project" ? label : env.name) : "";
  $<HTMLInputElement>("ef-slug").value = env?.name ?? "";
  b.slugTouched = Boolean(env);
  $<HTMLInputElement>("ef-url").value = env?.base_url ?? "";
  $<HTMLInputElement>("ef-prod").checked = Boolean(env?.is_production);
  $<HTMLTextAreaElement>("ef-hosts").value = (env?.allowed_hosts ?? []).join("\n");
  b.logins = (env?.secret_names ?? []).map((name) => ({
    uid: ++b.seq,
    name,
    existing: true,
    op: "keep" as const,
    value: "",
  }));
  renderLogins(b);
  $<HTMLAnchorElement>("ef-schedules-link").href = routeURL({
    project: ctx.projectId || "none",
    tab: "collections",
  });
  $("ef-hook-new").hidden = Boolean(env);
  $("ef-hook-cmd").textContent = ciHookCurl(
    apiBase() || location.origin,
    env ? env.id : t("evidence.env_form.hook_id_placeholder"),
  );
  const form = $<HTMLFormElement>("env-form");
  clearFormErrors(form);
  form
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      "input, textarea, select",
    )
    .forEach((x) => {
      x.disabled = !b.canEdit;
    });
  for (const r of kindRadios()) r.disabled = false;
  // A project environment's name is its id in prompts and links: it cannot change after creation.
  $<HTMLInputElement>("ef-slug").disabled = !b.canEdit || Boolean(env);
  setOff($<HTMLButtonElement>("ef-login-add"), {
    allowed: b.canSecrets,
    reason: env ? permission(env, "secrets").reason : editPerm.reason,
  });
  setOff($<HTMLButtonElement>("ef-save"), editPerm);
  $("ef-cancel").textContent = b.canEdit ? t("common.buttons.cancel") : t("common.buttons.close");
  syncKind(b);
  b.modal.open(!b.canEdit ? $("ef-cancel") : b.kind === "sandbox" ? $("ef-hosts") : $("ef-name"));
}

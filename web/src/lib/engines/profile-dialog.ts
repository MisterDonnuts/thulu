import { t } from "../../i18n";
import { api, ApiError } from "../api";
import { machineChoices } from "../llm-machine";
import type { EngineInfo, LLMProfile } from "../llm-profiles";
import { bindModal } from "../modal";
import type { Runner } from "../runners";
import { $ } from "../ui/dom";
import { setFieldError, setFieldWarning, setFormError } from "../ui/form";
import {
  PROFILE_FIELDS,
  PROFILE_MORE_ID,
  connectWays,
  editableWays,
  profileBody,
  profileDialogSubmit,
  profileDialogTitle,
  profileFieldId,
  profileFormHTML,
  profileProblem,
  shownFields,
  suggestedName,
  wayOf,
  type ProfileFormContext,
  type ProfileValues,
  type Way,
} from "./profile-form";

interface WorkloadIdentity {
  configured: boolean;
  error?: string;
  issuer?: string;
  jwks?: unknown;
  subject_prefix?: string;
}

export interface OpenProfile {
  engine: EngineInfo;
  editing: LLMProfile | null;
  profiles: LLMProfile[];
  runners: Runner[] | null;
}

export interface SavedProfile {
  engine: EngineInfo;
  profile: LLMProfile;
  created: boolean;
  keySent: boolean;
}

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export function mountProfileDialog(o: {
  signal: AbortSignal;
  onSaved: (saved: SavedProfile) => void;
}): (ask: OpenProfile) => void {
  const overlay = $("prof-modal");
  const form = $("prof-form") as HTMLFormElement;
  const save = $("prof-save") as HTMLButtonElement;
  let ctx: ProfileFormContext | null = null;
  let identity: Promise<WorkloadIdentity | null> | null = null;

  const dialog = bindModal(overlay, {
    onClose: () => {
      ctx = null;
      form.replaceChildren();
    },
  });
  document.addEventListener(
    "keydown",
    (ev) => {
      if (ev.key === "Escape" && dialog.isOpen()) dialog.close();
    },
    { signal: o.signal },
  );

  const control = (id: string) => form.querySelector<Control>(`#${id}`);

  function chosenWay(c: ProfileFormContext): Way {
    const picked =
      form.querySelector<HTMLInputElement>("input[name=prof-way]:checked")?.value ??
      control(profileFieldId("way"))?.value;
    return c.ways.find((w) => w === picked) ?? (c.editing ? wayOf(c.editing) : c.ways[0]);
  }

  function read(c: ProfileFormContext): ProfileValues {
    const out: Record<string, string | boolean> = {};
    for (const field of PROFILE_FIELDS) {
      const el = control(profileFieldId(field));
      out[field] =
        el instanceof HTMLInputElement && el.type === "checkbox"
          ? el.checked
          : (el?.value.trim() ?? "");
    }
    out.way = chosenWay(c);
    out.clearKey = out.clearKey === true;
    if (typeof out.isDefault !== "boolean") out.isDefault = true;
    return out as unknown as ProfileValues;
  }

  function sync(): void {
    if (!ctx) return;
    const v = read(ctx);
    const shown = shownFields(ctx.engine, v, ctx.editing);
    form.querySelectorAll<HTMLElement>("[data-pf]").forEach((el) => {
      el.hidden = !shown.has(el.dataset.pf as keyof ProfileValues);
    });
    const note = $("prof-cloud-note");
    note.hidden = v.way !== "cloud";
    note.textContent = shown.has("clearKey")
      ? t("settings.llm.hints.cloud_keep")
      : t("settings.llm.hints.cloud_identity");
    if (v.way === "federation") void showIdentity();
    else {
      $("prof-fed-details").hidden = true;
      $("prof-fed-unconfigured").hidden = true;
    }
    syncMore();
  }

  function syncMore(): void {
    const more = $(PROFILE_MORE_ID);
    more.hidden = !more.querySelector("[data-pf]:not([hidden]), #prof-fed-details:not([hidden])");
  }

  async function showIdentity(): Promise<void> {
    identity ??= api.get<WorkloadIdentity>("/workload-identity").catch(() => null);
    const asked = ctx;
    const wi = await identity;
    if (!wi) identity = null;
    if (!asked || ctx !== asked || chosenWay(asked) !== "federation") return;
    const warn = $("prof-fed-unconfigured");
    warn.hidden = !!wi?.configured;
    warn.textContent = wi?.error ?? t("settings.llm.errors.federation_unavailable");
    $("prof-fed-details").hidden = !wi?.configured;
    if (wi?.configured) {
      $("prof-fed-issuer").textContent = wi.issuer ?? "";
      $("prof-fed-subject").textContent = wi.subject_prefix ?? "";
      $("prof-fed-jwks").textContent = JSON.stringify(wi.jwks ?? {}, null, 2);
    }
    syncMore();
  }

  form.addEventListener("input", (ev) => {
    const el = ev.target as Control;
    setFieldError(el, "");
    setFormError($("prof-error"), "");
    if (el.id === profileFieldId("baseURL")) sync();
  });
  form.addEventListener("change", (ev) => {
    sync();
    if ((ev.target as Control).id !== profileFieldId("model")) return;
    const other = control(profileFieldId("otherModel"));
    if (other && !other.closest("[hidden]")) other.focus();
  });
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (ctx) void submit(ctx);
  });

  async function submit(c: ProfileFormContext): Promise<void> {
    const v = read(c);
    const problem = profileProblem(c.engine, v, c.editing);
    if (problem) {
      const el = control(profileFieldId(problem.field));
      const more = $(PROFILE_MORE_ID) as HTMLDetailsElement;
      if (el && more.contains(el)) more.open = true;
      if (el) setFieldError(el, problem.text, { focus: true });
      return;
    }
    const body = profileBody(c.engine, v, c.editing);
    save.disabled = true;
    try {
      const profile = c.editing
        ? await api.patch<LLMProfile>(`/llm-profiles/${encodeURIComponent(c.editing.id)}`, body)
        : await api.post<LLMProfile>("/llm-profiles", body);
      if (ctx === c) dialog.close();
      o.onSaved({
        engine: c.engine,
        profile,
        created: !c.editing,
        keySent: "key" in body,
      });
    } catch (err) {
      if (ctx === c)
        setFormError(
          $("prof-error"),
          err instanceof ApiError && err.message
            ? err.message
            : t("settings.llm.errors.save_failed"),
        );
    } finally {
      save.disabled = false;
    }
  }

  return ({ engine, editing, profiles, runners }) => {
    const mine = profiles.filter((p) => p.engine === engine.name);
    const first = !mine.length;
    const c: ProfileFormContext = {
      engine,
      editing,
      first,
      hasDefault: mine.some((p) => p.is_default),
      name: editing?.name ?? (first ? suggestedName(engine, profiles) : ""),
      ways: editing ? editableWays(engine, editing) : connectWays(engine, runners),
      machines: machineChoices(runners, engine.name, engine.label, profiles, editing),
    };
    ctx = c;
    form.innerHTML = profileFormHTML(c);
    $("prof-modal-title").textContent = profileDialogTitle(c);
    save.textContent = profileDialogSubmit(c);
    save.disabled = false;
    if (!c.machines.length) {
      const runner = control(profileFieldId("runner"));
      if (runner) setFieldWarning(runner, t("settings.llm.hints.no_machines"));
    }
    sync();
    dialog.open(
      control(
        profileFieldId(editing ? "model" : first ? (c.ways.length > 1 ? "way" : "key") : "name"),
      ) ?? form.querySelector<HTMLInputElement>("input[name=prof-way]"),
    );
  };
}

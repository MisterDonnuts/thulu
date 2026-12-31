import { t } from "../../i18n";
import type { EngineInfo, LLMProfile } from "../llm-profiles";
import { effortLabel, isCloudProvider, providerLabel } from "../llm-profiles";
import type { MachineChoice } from "../llm-machine";
import type { Runner } from "../runners";
import { calloutHTML } from "../ui/callout";
import { checkGroupHTML, checkHTML } from "../ui/check";
import { codeBlockHTML } from "../ui/code";
import { inputHTML, selectHTML, textareaHTML, type InputOptions } from "../ui/control";
import { disclosureHTML } from "../ui/disclosure";
import { esc, type Attrs } from "../ui/dom";
import { fieldHTML, formErrorHTML, formSectionHTML } from "../ui/form";

export type Way = "key" | "machine" | "cloud" | "federation";

export const OTHER_MODEL = "__other";

export interface ProfileValues {
  way: Way;
  name: string;
  provider: string;
  cloud: string;
  key: string;
  baseURL: string;
  authHeader: string;
  orgID: string;
  runner: string;
  region: string;
  project: string;
  smallModel: string;
  awsKeyID: string;
  awsSecret: string;
  awsSession: string;
  bedrockKey: string;
  gcpSA: string;
  clearKey: boolean;
  fedRule: string;
  fedAccount: string;
  fedOrg: string;
  fedWorkspace: string;
  model: string;
  otherModel: string;
  effort: string;
  isDefault: boolean;
}

export type ProfileField = keyof ProfileValues;

const FIELD_IDS: Record<ProfileField, string> = {
  way: "prof-way",
  name: "prof-name",
  provider: "prof-provider",
  cloud: "prof-cloud",
  key: "prof-key",
  baseURL: "prof-base-url",
  authHeader: "prof-auth-header",
  orgID: "prof-org-id",
  runner: "prof-runner",
  region: "prof-region",
  project: "prof-project",
  smallModel: "prof-small-model",
  awsKeyID: "prof-aws-key-id",
  awsSecret: "prof-aws-secret",
  awsSession: "prof-aws-session",
  bedrockKey: "prof-bedrock-key",
  gcpSA: "prof-gcp-sa",
  clearKey: "prof-clear-key",
  fedRule: "prof-fed-rule",
  fedAccount: "prof-fed-account",
  fedOrg: "prof-fed-org",
  fedWorkspace: "prof-fed-workspace",
  model: "prof-model",
  otherModel: "prof-other-model",
  effort: "prof-effort",
  isDefault: "prof-default",
};

export const PROFILE_FIELDS = Object.keys(FIELD_IDS) as ProfileField[];

export function profileFieldId(field: ProfileField): string {
  return FIELD_IDS[field];
}

const directProviders = (eng: EngineInfo) =>
  (eng.providers ?? [eng.provider]).filter((p) => !isCloudProvider(p));

const cloudProviders = (eng: EngineInfo) => (eng.providers ?? []).filter(isCloudProvider);

const keyKinds = (eng: EngineInfo) => (eng.key_kinds ?? []).filter((k) => !k.federated);

const federatedKind = (eng: EngineInfo) => (eng.key_kinds ?? []).find((k) => k.federated);

export function connectWays(eng: EngineInfo, runners: Runner[] | null): Way[] {
  const ways: Way[] = ["key"];
  if (eng.machine_login && runners) ways.push("machine");
  if (cloudProviders(eng).length) ways.push("cloud");
  if (federatedKind(eng)) ways.push("federation");
  return ways;
}

export function wayOf(p: LLMProfile): Way {
  if (p.runner_id) return "machine";
  if (isCloudProvider(p.provider)) return "cloud";
  return p.federation ? "federation" : "key";
}

export function editableWays(eng: EngineInfo, p: LLMProfile): Way[] {
  if (p.runner_id) return ["machine"];
  return connectWays(eng, null);
}

export function commonPrefix(eng: EngineInfo): string {
  const [first = "", ...rest] = keyKinds(eng).map((k) => k.prefix);
  let n = first.length;
  for (const p of rest) while (!p.startsWith(first.slice(0, n))) n--;
  return first.slice(0, n);
}

function kindOfKey(eng: EngineInfo, key: string): string | undefined {
  const kinds = keyKinds(eng);
  const named = kinds.find((k) => k.prefix && key.startsWith(k.prefix));
  return (named ?? kinds.at(0))?.id;
}

export function providerOf(eng: EngineInfo, v: ProfileValues): string {
  if (v.way === "cloud") return v.cloud;
  if (v.way === "key") return v.provider || eng.provider;
  return eng.provider;
}

const needsBaseURL = (eng: EngineInfo) => (eng.providers ?? []).includes("openai-compatible");

export function shownFields(
  eng: EngineInfo,
  v: ProfileValues,
  editing: LLMProfile | null,
): Set<ProfileField> {
  const out = new Set<ProfileField>(["way", "name", "model", "isDefault"]);
  const show = (...fields: ProfileField[]) => fields.forEach((f) => out.add(f));
  if (v.model === OTHER_MODEL) show("otherModel");
  if (eng.effort) show("effort");
  if (v.way === "key") {
    show("key");
    if (directProviders(eng).length > 1) show("provider");
    if (eng.base_url) show("baseURL");
    if (eng.auth_header && v.baseURL) show("authHeader");
  }
  if (v.way === "machine") show("runner");
  if (eng.org_id && (v.way === "key" || v.way === "federation")) show("orgID");
  if (v.way === "federation") show("fedRule", "fedAccount", "fedOrg", "fedWorkspace");
  if (v.way === "cloud") {
    show("cloud", "region", "smallModel");
    if (v.cloud === "vertex") show("project", "gcpSA");
    else show("awsKeyID", "awsSecret", "awsSession", "bedrockKey");
    if (editing?.has_key && editing.provider === v.cloud) show("clearKey");
  }
  return out;
}

export interface FormProblem {
  field: ProfileField;
  text: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function keyProblem(
  eng: EngineInfo,
  v: ProfileValues,
  editing: LLMProfile | null,
): FormProblem | null {
  const moved =
    !!editing &&
    (wayOf(editing) !== "key" || (editing.provider ?? eng.provider) !== providerOf(eng, v));
  if (!v.key && (!editing || moved))
    return { field: "key", text: t("lib.llm_profiles.errors.key_required") };
  const prefix = commonPrefix(eng);
  if (v.key && prefix && !v.baseURL && !v.key.startsWith(prefix))
    return {
      field: "key",
      text: t("lib.llm_profiles.errors.prefix", { engine: eng.label, prefix }),
    };
  if (providerOf(eng, v) === "openai-compatible" && !v.baseURL)
    return { field: "baseURL", text: t("lib.llm_profiles.errors.base_url_required") };
  return null;
}

function cloudProblem(v: ProfileValues): FormProblem | null {
  if (!v.region) return { field: "region", text: t("lib.llm_profiles.errors.region_required") };
  if (v.cloud === "vertex")
    return v.project
      ? null
      : { field: "project", text: t("lib.llm_profiles.errors.project_required") };
  if (Boolean(v.awsKeyID) !== Boolean(v.awsSecret))
    return {
      field: v.awsKeyID ? "awsSecret" : "awsKeyID",
      text: t("lib.llm_profiles.errors.aws_pair"),
    };
  return null;
}

function federationProblem(v: ProfileValues): FormProblem | null {
  if (!v.fedRule.startsWith("fdrl_"))
    return {
      field: "fedRule",
      text: t("lib.llm_profiles.errors.starts_with", { prefix: "fdrl_" }),
    };
  if (!v.fedAccount.startsWith("svac_"))
    return {
      field: "fedAccount",
      text: t("lib.llm_profiles.errors.starts_with", { prefix: "svac_" }),
    };
  if (!UUID.test(v.fedOrg))
    return { field: "fedOrg", text: t("lib.llm_profiles.errors.federation_org") };
  if (v.fedWorkspace && !v.fedWorkspace.startsWith("wrkspc_"))
    return {
      field: "fedWorkspace",
      text: t("lib.llm_profiles.errors.starts_with", { prefix: "wrkspc_" }),
    };
  return null;
}

export function profileProblem(
  eng: EngineInfo,
  v: ProfileValues,
  editing: LLMProfile | null,
): FormProblem | null {
  if (!v.name) return { field: "name", text: t("lib.llm_profiles.errors.name_required") };
  return connectionProblem(eng, v, editing) ?? modelProblem(v);
}

function modelProblem(v: ProfileValues): FormProblem | null {
  return v.model === OTHER_MODEL && !v.otherModel
    ? { field: "otherModel", text: t("lib.llm_profiles.errors.model_required") }
    : null;
}

function connectionProblem(
  eng: EngineInfo,
  v: ProfileValues,
  editing: LLMProfile | null,
): FormProblem | null {
  switch (v.way) {
    case "key":
      return keyProblem(eng, v, editing);
    case "machine":
      return v.runner
        ? null
        : { field: "runner", text: t("lib.llm_machine.errors.runner_required") };
    case "cloud":
      return cloudProblem(v);
    case "federation":
      return federationProblem(v);
  }
}

function secrets(eng: EngineInfo, v: ProfileValues): Record<string, string | undefined> {
  if (v.way === "key") return v.key ? { key: v.key, kind: kindOfKey(eng, v.key) } : {};
  if (v.way !== "cloud") return {};
  if (v.cloud === "vertex") return { gcp_service_account_json: v.gcpSA };
  return {
    key: v.bedrockKey,
    aws_access_key_id: v.awsKeyID,
    aws_secret_access_key: v.awsSecret,
    aws_session_token: v.awsSession,
  };
}

export function profileBody(
  eng: EngineInfo,
  v: ProfileValues,
  editing: LLMProfile | null,
): Record<string, unknown> {
  const shown = shownFields(eng, v, editing);
  const own = (field: ProfileField) => (shown.has(field) ? v[field] : "");
  const body: Record<string, unknown> = {
    name: v.name,
    model: v.model === OTHER_MODEL ? v.otherModel : v.model,
    effort: own("effort"),
  };
  if (v.way === "machine") body.runner_id = v.runner;
  else
    Object.assign(body, {
      provider: providerOf(eng, v),
      base_url: own("baseURL"),
      org_id: own("orgID"),
      auth_header: own("authHeader"),
      region: own("region"),
      project_id: own("project"),
      small_fast_model: own("smallModel"),
    });
  for (const [name, value] of Object.entries(secrets(eng, v))) if (value) body[name] = value;
  if (v.way === "federation") {
    body.kind = federatedKind(eng)?.id;
    body.federation = {
      federation_rule_id: v.fedRule,
      organization_id: v.fedOrg,
      service_account_id: v.fedAccount,
      workspace_id: v.fedWorkspace,
    };
  }
  if (shown.has("clearKey") && v.clearKey) body.clear_key = true;
  if (!editing) body.engine = eng.name;
  if (!editing || v.isDefault !== !!editing.is_default) body.is_default = v.isDefault;
  return body;
}

export function suggestedName(eng: EngineInfo, profiles: LLMProfile[]): string {
  const name = `default-${eng.name}`;
  return profiles.some((p) => p.name === name) ? "" : name;
}

export interface ProfileFormContext {
  engine: EngineInfo;
  editing: LLMProfile | null;
  first: boolean;
  hasDefault: boolean;
  name: string;
  ways: Way[];
  machines: MachineChoice[];
}

export function profileDialogTitle(c: ProfileFormContext): string {
  if (c.editing) return c.editing.name;
  return c.first
    ? t("settings.llm.modal.first_title", { engine: c.engine.label })
    : t("settings.llm.modal.add_title", { engine: c.engine.label });
}

export function profileDialogSubmit(c: ProfileFormContext): string {
  if (c.editing) return t("common.buttons.save");
  return c.first ? t("settings.llm.buttons.configure") : t("settings.llm.buttons.add");
}

interface FieldText {
  label: string;
  help?: string;
  optional?: boolean;
  cls?: string;
}

function field(name: ProfileField, o: FieldText, control: (attrs: Attrs) => string): string {
  const id = FIELD_IDS[name];
  return fieldHTML({
    label: o.label,
    for: id,
    optional: o.optional,
    help: o.help,
    errorId: `${id}-error`,
    warnId: name === "runner" ? `${id}-warn` : undefined,
    cls: o.cls,
    attrs: { "data-pf": name },
    control: control({ id, "aria-describedby": o.help ? `${id}-help` : undefined }),
  });
}

const input = (
  name: ProfileField,
  o: FieldText & { value?: string; placeholder?: string } & Pick<InputOptions, "type" | "mono">,
) =>
  field(name, o, (attrs) =>
    inputHTML({
      type: o.type,
      mono: o.mono,
      attrs: {
        ...attrs,
        value: o.value,
        placeholder: o.placeholder,
        autocomplete: "off",
        spellcheck: "false",
      },
    }),
  );

const select = (
  name: ProfileField,
  o: FieldText & { value?: string; options: Array<{ value: string; label: string }> },
) => field(name, o, (attrs) => selectHTML({ options: o.options, value: o.value, attrs }));

const WAY_TEXT: Record<Way, () => { label: string; hint: string }> = {
  key: () => ({ label: t("settings.llm.ways.key"), hint: t("settings.llm.ways.key_hint") }),
  machine: () => ({
    label: t("settings.llm.ways.machine"),
    hint: t("settings.llm.ways.machine_hint"),
  }),
  cloud: () => ({ label: t("settings.llm.ways.cloud"), hint: t("settings.llm.ways.cloud_hint") }),
  federation: () => ({
    label: t("settings.llm.ways.federation"),
    hint: t("settings.llm.ways.federation_hint"),
  }),
};

function waysHTML(c: ProfileFormContext): string {
  if (c.ways.length < 2) return "";
  return formSectionHTML({
    legend: t("settings.llm.labels.way"),
    group: true,
    bodyHTML: checkGroupHTML({
      type: "radio",
      name: FIELD_IDS.way,
      label: t("settings.llm.labels.way"),
      items: c.ways.map((way) => ({
        ...WAY_TEXT[way](),
        card: true,
        value: way,
        id: `prof-way-${way}`,
        checked: way === c.ways[0],
      })),
    }),
  });
}

function connectionHTML(c: ProfileFormContext): string {
  const { engine: eng, editing: p } = c;
  const prefix = commonPrefix(eng);
  const clouds = cloudProviders(eng);
  const hint = p?.key_hint ?? "";
  return (
    select("provider", {
      label: t("settings.llm.labels.provider"),
      value: isCloudProvider(p?.provider) ? "" : (p?.provider ?? eng.provider),
      options: directProviders(eng).map((x) => ({ value: x, label: providerLabel(x) })),
    }) +
    input("key", {
      type: "password",
      label: p ? t("settings.llm.labels.replace_key") : t("settings.llm.labels.key"),
      help: p ? t("settings.llm.hints.keep_key") : undefined,
      placeholder: hint || (prefix ? `${prefix}…` : ""),
    }) +
    (needsBaseURL(eng) ? baseURLHTML(c) : "") +
    select("runner", {
      label: t("settings.llm.labels.machine"),
      help: t("settings.llm.hints.machine"),
      value: p?.runner_id,
      options: c.machines.map((m) => ({ value: m.id, label: m.label })),
    }) +
    select("cloud", {
      label: t("settings.llm.labels.cloud"),
      value: p?.provider,
      options: clouds.map((x) => ({ value: x, label: providerLabel(x) })),
    }) +
    input("project", { label: t("settings.llm.labels.project_id"), value: p?.project_id }) +
    input("region", {
      label: t("settings.llm.labels.region"),
      value: p?.region,
      placeholder: "us-east-1", // i18n-ignore a region id
    }) +
    `<p class="field-help" id="prof-cloud-note"></p>` +
    input("awsKeyID", { label: t("settings.llm.labels.aws_key_id"), optional: true }) +
    input("awsSecret", {
      type: "password",
      label: t("settings.llm.labels.aws_secret"),
      optional: true,
    }) +
    field("gcpSA", { label: t("settings.llm.labels.gcp_sa"), optional: true }, (attrs) =>
      textareaHTML({ mono: true, attrs: { ...attrs, rows: 4, spellcheck: "false" } }),
    ) +
    input("fedRule", {
      mono: true,
      label: t("settings.llm.labels.fed_rule"),
      value: p?.federation?.federation_rule_id,
      placeholder: "fdrl_…",
    }) +
    input("fedAccount", {
      mono: true,
      label: t("settings.llm.labels.fed_service_account"),
      value: p?.federation?.service_account_id,
      placeholder: "svac_…",
    }) +
    input("fedOrg", {
      mono: true,
      label: t("settings.llm.labels.fed_org"),
      value: p?.federation?.organization_id,
      placeholder: "00000000-0000-0000-0000-000000000000",
    }) +
    calloutHTML({ id: "prof-fed-unconfigured", tone: "warn", bare: true, attrs: { hidden: true } })
  );
}

function baseURLHTML(c: ProfileFormContext): string {
  const upFront = needsBaseURL(c.engine);
  return input("baseURL", {
    type: "url",
    label: t("settings.llm.labels.base_url"),
    help: upFront ? undefined : t("settings.llm.hints.gateway"),
    value: c.editing?.base_url,
    placeholder: upFront ? "https://api.deepseek.com" : "https://litellm.internal", // i18n-ignore example addresses
  });
}

function modelHTML(c: ProfileFormContext): string {
  const { engine: eng, editing: p } = c;
  const model = p?.model ?? "";
  const ids = [...new Set([...(eng.models ?? []), model].filter(Boolean))];
  const own = eng.fallback_model
    ? t("settings.llm.model.engine_default", { model: eng.fallback_model })
    : t("settings.llm.model.engine_choice");
  const effort = eng.effort
    ? select("effort", {
        label: t("settings.llm.labels.effort"),
        value: p?.effort,
        options: [
          { value: "", label: t("settings.llm.model.engine_choice") },
          ...["low", "medium", "high"].map((x) => ({ value: x, label: effortLabel(x) })),
        ],
      })
    : "";
  const pick = select("model", {
    label: t("settings.llm.labels.model"),
    value: model,
    options: [
      { value: "", label: own },
      ...ids.map((m) => ({ value: m, label: m })),
      { value: OTHER_MODEL, label: t("settings.llm.model.other") },
    ],
  });
  return (
    (effort ? `<div class="eng-two">${pick}${effort}</div>` : pick) +
    input("otherModel", { label: t("settings.llm.labels.other_model") })
  );
}

function issuerHTML(): string {
  const block = (id: string, label: string, multiline = false) =>
    codeBlockHTML({
      textId: id,
      copy: true,
      label,
      multiline,
      maxHeight: multiline ? "sm" : undefined,
    });
  return (
    `<div class="form-stack" id="prof-fed-details" hidden>` +
    `<p class="field-help">${esc(t("settings.llm.hints.federation_console"))}</p>` +
    block("prof-fed-issuer", t("settings.llm.labels.fed_issuer")) +
    block("prof-fed-subject", t("settings.llm.labels.fed_subject")) +
    `<p class="field-help">${esc(t("settings.llm.hints.federation_jwks"))}</p>` +
    block("prof-fed-jwks", t("settings.llm.labels.fed_jwks"), true) +
    `</div>`
  );
}

function nameHTML(c: ProfileFormContext): string {
  return input("name", {
    label: t("settings.llm.labels.name"),
    value: c.name,
    placeholder: t("settings.llm.placeholders.name"),
  });
}

function moreHTML(c: ProfileFormContext): string {
  const p = c.editing;
  const changeWay =
    p && c.ways.length > 1
      ? select("way", {
          label: t("settings.llm.labels.way"),
          value: wayOf(p),
          options: c.ways.map((way) => ({ value: way, label: WAY_TEXT[way]().label })),
        })
      : "";
  return (
    (c.first ? nameHTML(c) : "") +
    (needsBaseURL(c.engine) ? "" : baseURLHTML(c)) +
    select("authHeader", {
      label: t("settings.llm.labels.auth_header"),
      value: p?.auth_header === "bearer" ? "bearer" : "",
      options: [
        { value: "", label: t("settings.llm.auth_header.x_api_key") },
        { value: "bearer", label: t("settings.llm.auth_header.bearer") },
      ],
    }) +
    input("orgID", {
      label: t("settings.llm.labels.org_id"),
      optional: true,
      value: p?.org_id,
      placeholder: "org-…",
    }) +
    input("smallModel", {
      label: t("settings.llm.labels.small_model"),
      help: t("settings.llm.hints.small_model"),
      optional: true,
      value: p?.small_fast_model,
    }) +
    input("awsSession", {
      type: "password",
      label: t("settings.llm.labels.aws_session"),
      optional: true,
    }) +
    input("bedrockKey", {
      type: "password",
      label: t("settings.llm.labels.bedrock_key"),
      help: t("settings.llm.hints.bedrock_key"),
      optional: true,
    }) +
    checkHTML({
      id: FIELD_IDS.clearKey,
      label: t("settings.llm.labels.clear_key"),
      attrs: { "data-pf": "clearKey" },
    }) +
    input("fedWorkspace", {
      mono: true,
      label: t("settings.llm.labels.fed_workspace"),
      help: t("settings.llm.hints.fed_workspace"),
      optional: true,
      value: p?.federation?.workspace_id,
      placeholder: "wrkspc_…",
    }) +
    issuerHTML() +
    changeWay
  );
}

export const PROFILE_MORE_ID = "prof-more";

export function profileFormHTML(c: ProfileFormContext): string {
  const asksDefault = !c.first && !c.editing?.is_default;
  return (
    (c.first ? "" : nameHTML(c)) +
    (c.editing ? "" : waysHTML(c)) +
    connectionHTML(c) +
    modelHTML(c) +
    (asksDefault
      ? checkHTML({
          id: FIELD_IDS.isDefault,
          label: t("settings.llm.labels.use_as_default"),
          checked: !c.editing && !c.hasDefault,
        })
      : "") +
    disclosureHTML({
      id: PROFILE_MORE_ID,
      variant: "fields",
      ruled: true,
      summary: t("settings.llm.labels.more"),
      bodyHTML: `<div class="form-stack">${moreHTML(c)}</div>`,
    }) +
    formErrorHTML({ id: "prof-error" })
  );
}

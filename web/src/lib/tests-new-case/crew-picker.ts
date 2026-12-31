import { t } from "../../i18n";
import { agentUsable } from "./crew";
import type { RecordingAgent } from "../evidence-view";
import { buttonHTML } from "../ui/button";
import { checkGroupHTML } from "../ui/check";
import { inputHTML } from "../ui/control";
import { esc } from "../ui/dom";
import { noteHTML } from "../ui/note";
import { tagHTML } from "../ui/tag";
import {
  credentialLabel,
  credentialOf,
  executorName,
  executorProblem,
  isSame,
  loadCredentialModels,
  modelOf,
  suggestedModel,
  type Credential,
  type Crew,
  type Executor,
  type ExecutorChoices,
} from "./crew";

const MODELS_SHOWN = 6;

interface Option {
  value: string;
  on: boolean;
  icon: string;
  title: string;
  tag?: string;
  desc: string;
  off?: boolean;
}

function optionsHTML(
  o: { data: "exec" | "tester"; label: string; labelId: string; addHTML?: string },
  options: readonly Option[],
): string {
  return (
    `<div class="crew-col">` +
    noteHTML({ tag: "h3", strong: true, id: o.labelId, text: o.label }) +
    checkGroupHTML({
      type: "radio",
      name: `crew-${o.data}`,
      labelledBy: o.labelId,
      items: options.map((x) => ({
        card: true,
        icon: x.icon,
        value: x.value,
        checked: x.on,
        disabled: x.off,
        labelHTML: esc(x.title) + (x.tag ? ` ${tagHTML(x.tag, { size: "sm" })}` : ""),
        hint: x.desc,
        inputAttrs: { [`data-${o.data}`]: x.value },
      })),
    }) +
    `${o.addHTML ?? ""}</div>`
  );
}

const addHTML = (label: string, href: string): string =>
  `<div>${buttonHTML({ label, href, icon: "plus", variant: "ghost", size: "sm" })}</div>`;

const credKey = (c: Pick<Credential, "engine" | "profile">): string => `${c.engine}|${c.profile}`;

function modelsRowHTML(c: Credential, e: Executor, choices: ExecutorChoices): string {
  const chosen = e.kind === "model" && credentialOf(choices, e) === c ? (e.model ?? "") : "";
  const label = `${c.engine_label}, ${credentialLabel(c)}`;
  const head = noteHTML({
    cls: "crew-cred-name",
    html: `<b>${esc(c.engine_label)}</b> ${esc(credentialLabel(c))}`,
  });
  if (!c.ready)
    return `<div class="crew-cred">${head}${noteHTML({ text: c.reason ?? t("tests.crew.gone") })}</div>`;
  const list = c.models.slice(0, MODELS_SHOWN);
  if (chosen && !list.includes(chosen)) list.push(chosen);
  const key = credKey(c);
  const listId = `crew-models-${key.replace(/[^\w-]/g, "-")}`;
  const models = checkGroupHTML({
    type: "radio",
    name: listId,
    cls: "crew-models-of",
    label: t("tests.crew.models_of", { credential: label }),
    items: list.map((m) => ({
      label: m,
      value: m,
      checked: m === chosen,
      inputAttrs: { "data-model": m, "data-cred": key },
    })),
  });
  const own = inputHTML({
    cls: "crew-own",
    attrs: {
      "data-own-model": key,
      "data-lists": c.lists_models ? c.profile : undefined,
      list: c.lists_models ? listId : undefined,
      "aria-label": t("tests.crew.other_label", { credential: label }),
      placeholder: t("tests.crew.other"),
      autocomplete: "off",
      spellcheck: "false",
    },
  });
  const known = c.lists_models ? `<datalist id="${esc(listId)}"></datalist>` : "";
  return `<div class="crew-cred">${head}${models}${own}${known}</div>`;
}

export function executorHTML(
  e: Executor,
  choices: ExecutorChoices | null,
  labelledBy: string,
): string {
  const model = e.kind === "model";
  const anyModel = Boolean(suggestedModel(choices));
  const decision = choices?.decision ?? [];
  const problem = executorProblem(choices, e);
  const options: Option[] = [
    {
      value: "same",
      on: isSame(e),
      icon: "bot",
      title: t("tests.crew.same"),
      desc: t("tests.crew.same_desc"),
    },
    {
      value: "model",
      on: model,
      icon: "feather",
      title: t("tests.crew.model"),
      tag: model ? executorName(e) : undefined,
      desc:
        model && problem
          ? problem
          : choices && !anyModel
            ? t("tests.crew.model_none")
            : t("tests.crew.model_desc"),
      off: Boolean(choices) && !anyModel,
    },
    ...decision.map((d) => ({
      value: `decision:${d.provider}`,
      on: e.kind === "decision" && e.provider === d.provider,
      icon: "zap",
      title: t("tests.crew.decision"),
      tag: d.label,
      desc: d.ready ? t("tests.crew.decision_desc") : (d.reason ?? t("tests.crew.gone")),
      off: !d.ready,
    })),
  ];
  const setup = decision.some((d) => !d.ready)
    ? addHTML(t("tests.crew.decision_setup"), "/settings/#llm")
    : "";
  const models =
    model && choices
      ? `<div class="crew-models">${choices.credentials.map((c) => modelsRowHTML(c, e, choices)).join("")}</div>`
      : "";
  return (
    optionsHTML(
      { data: "exec", label: t("tests.crew.clicks"), labelId: labelledBy, addHTML: setup },
      options,
    ) + models
  );
}

function testersHTML(agents: readonly RecordingAgent[], chosen: string): string {
  return optionsHTML(
    {
      data: "tester",
      label: t("tests.crew.thinks"),
      labelId: "crew-thinks",
      addHTML: addHTML(t("tests.crew.add_agent"), "/agents/"),
    },
    agents.map((a) => ({
      value: a.name || a.type,
      on: (a.name || a.type) === chosen,
      icon: "bot",
      title: a.name || a.type,
      tag: a.model
        ? t("tests.crew.runs_on", { model: a.model, engine: a.engine_label ?? "" })
        : a.engine_label,
      desc: agentUsable(a) ? (a.description ?? "") : (a.reason ?? t("tests.crew.gone")),
      off: !agentUsable(a),
    })),
  );
}

export function crewHTML(
  crew: Crew,
  agents: readonly RecordingAgent[] | null,
  choices: ExecutorChoices | null,
): string {
  const note = agents ? t("tests.crew.remembered") : t("tests.crew.live_note");
  const cls = agents ? "crew crew-two" : "crew";
  return (
    `<div class="${cls}">` +
    (agents ? testersHTML(agents, crew.agent) : "") +
    executorHTML(crew.executor, choices, "crew-clicks") +
    noteHTML({ size: "xs", cls: "crew-foot", text: note }) +
    `</div>`
  );
}

function focusKey(root: HTMLElement): string {
  const el = document.activeElement as HTMLElement | null;
  if (!el || !root.contains(el)) return "";
  for (const [k, attr] of [
    ["tester", "data-tester"],
    ["exec", "data-exec"],
  ] as const) {
    const v = el.dataset[k];
    if (v) return `[${attr}="${CSS.escape(v)}"]`;
  }
  if (el.dataset.model !== undefined)
    return `[data-cred="${CSS.escape(el.dataset.cred ?? "")}"][data-model="${CSS.escape(el.dataset.model)}"]`;
  if (el.dataset.ownModel) return "[data-model]:checked";
  return "";
}

export function paintKeepingFocus(root: HTMLElement, html: string): void {
  const key = focusKey(root);
  root.innerHTML = html;
  if (key) root.querySelector<HTMLElement>(key)?.focus();
}

export interface ExecutorBinding {
  executor(): Executor;
  choices(): ExecutorChoices | null;
  pick(e: Executor): void;
}

export function bindExecutor(root: HTMLElement, o: ExecutorBinding, signal: AbortSignal): void {
  let lastModel: Executor | null = null;
  let picking = false;
  const pick = (e: Executor): void => {
    if (picking) return;
    picking = true;
    try {
      o.pick(e);
    } finally {
      picking = false;
    }
  };
  const credentialBy = (key: string | undefined): Credential | undefined =>
    o.choices()?.credentials.find((c) => credKey(c) === key);

  function choose(value: string): void {
    const now = o.executor();
    if (now.kind === "model") lastModel = now;
    if (value === "same") pick({});
    else if (value === "model") {
      const e = lastModel ?? suggestedModel(o.choices());
      if (e && now.kind !== "model") pick(e);
    } else if (value.startsWith("decision:"))
      pick({ kind: "decision", provider: value.slice("decision:".length) });
  }

  function typed(input: HTMLInputElement): void {
    const c = credentialBy(input.dataset.ownModel);
    const model = input.value.trim();
    if (c && model) pick(modelOf(c, model));
  }

  root.addEventListener(
    "keydown",
    (ev) => {
      const el = ev.target;
      if (!(el instanceof HTMLInputElement) || ev.key !== "Enter") return;
      ev.preventDefault();
      if (el.dataset.ownModel) typed(el);
    },
    { signal },
  );
  root.addEventListener(
    "change",
    (ev) => {
      const el = ev.target;
      if (!(el instanceof HTMLInputElement)) return;
      if (el.dataset.ownModel) typed(el);
      else if (el.dataset.exec) choose(el.dataset.exec);
      else if (el.dataset.model) {
        const c = credentialBy(el.dataset.cred);
        if (c) pick(modelOf(c, el.dataset.model));
      } else return;
      for (const x of root.querySelectorAll<HTMLInputElement>("[data-exec],[data-model]"))
        x.checked = x.defaultChecked;
    },
    { signal },
  );
  root.addEventListener(
    "focusin",
    (ev) => {
      const el = ev.target;
      if (!(el instanceof HTMLInputElement) || !el.dataset.lists) return;
      const list = el.parentElement?.querySelector("datalist");
      if (!list || list.childElementCount) return;
      void loadCredentialModels(el.dataset.lists).then(
        (models) => {
          list.innerHTML = models.map((m) => `<option value="${esc(m)}"></option>`).join("");
        },
        () => undefined,
      );
    },
    { signal },
  );
}

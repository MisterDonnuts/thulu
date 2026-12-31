import { t } from "../i18n";
import { cleanExecutor, isSame, type Executor, type ExecutorChoices } from "./tests-new-case/crew";
import { bindExecutor, executorHTML, paintKeepingFocus } from "./tests-new-case/crew-picker";
import { buttonHTML } from "./ui/button";
import { checkHTML } from "./ui/check";
import { esc } from "./ui/dom";
import { icoSvg } from "./ui/icon";
import { noteHTML } from "./ui/note";
import { panelHTML } from "./ui/panel";

export interface AgentTester {
  on: boolean;
  executor: Executor;
}

export function normalizeTester(raw: unknown): AgentTester {
  const r = (raw ?? {}) as { on?: unknown; executor?: unknown };
  const e = cleanExecutor(r.executor);
  return { on: r.on === true, executor: isSame(e) ? { kind: "same" } : e };
}

export interface TesterNeeds {
  chat: boolean;
  kind?: boolean;
  prompt: boolean | null;
}

function needHTML(ok: boolean, text: string, action = ""): string {
  return noteHTML({
    tag: "div",
    tone: ok ? "neutral" : "warn",
    cls: "tester-need",
    attrs: { role: "listitem" },
    html: `${icoSvg(ok ? "check" : "alert", { size: "sm" })}<span>${esc(text)}</span>${action}`,
  });
}

export function testerHTML(
  v: AgentTester,
  needs: TesterNeeds,
  choices: ExecutorChoices | null,
): string {
  const on = checkHTML({
    id: "tester-on",
    label: t("agents.tester.on"),
    hint: t("agents.tester.on_hint"),
    checked: v.on || !!needs.kind,
    disabled: !!needs.kind,
    reason: needs.kind ? t("agents.tester.kind_locked") : undefined,
  });
  if (!v.on && !needs.kind) return on;
  const prompt =
    needs.prompt === null
      ? ""
      : needHTML(
          needs.prompt,
          needs.prompt ? t("agents.tester.prompt_ok") : t("agents.tester.prompt_missing"),
          needs.prompt
            ? ""
            : buttonHTML({
                label: t("agents.tester.prompt_go"),
                variant: "ghost",
                size: "sm",
                attrs: { "data-open-prompts": "" },
              }),
        );
  const list =
    needHTML(
      needs.chat,
      needs.chat ? t("agents.tester.chat_ok") : t("agents.tester.chat_missing"),
    ) +
    prompt +
    needHTML(true, t("agents.tester.browser_ok"));
  return (
    on +
    `<div class="tester-needs check-nested" role="list">${list}</div>` +
    panelHTML({
      tag: "div",
      size: "sm",
      bodyHTML:
        executorHTML(v.executor, choices, "tester-clicks") +
        noteHTML({ size: "xs", text: t("agents.tester.executor_hint") }),
    })
  );
}

export interface TesterField {
  value(): AgentTester;
  needs(): TesterNeeds;
  choices(): ExecutorChoices | null;
  change(v: AgentTester): void;
  openPrompts(): void;
}

export function mountTester(root: HTMLElement, f: TesterField, signal: AbortSignal): () => void {
  const paint = () => paintKeepingFocus(root, testerHTML(f.value(), f.needs(), f.choices()));
  root.addEventListener(
    "change",
    (e) => {
      const el = e.target as HTMLInputElement;
      if (el.id !== "tester-on") return;
      f.change({ ...f.value(), on: el.checked });
      paint();
      root.querySelector<HTMLElement>("#tester-on")?.focus();
    },
    { signal },
  );
  root.addEventListener(
    "click",
    (e) => {
      if ((e.target as HTMLElement).closest("[data-open-prompts]")) f.openPrompts();
    },
    { signal },
  );
  bindExecutor(
    root,
    {
      executor: () => f.value().executor,
      choices: f.choices,
      pick: (e) => {
        f.change({ ...f.value(), executor: isSame(e) ? { kind: "same" } : e });
        paint();
      },
    },
    signal,
  );
  paint();
  return paint;
}

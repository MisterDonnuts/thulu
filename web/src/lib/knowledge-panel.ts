import { t } from "../i18n";
import { api } from "./api";
import { roleWithin } from "./api-keys";
import { apiBase, sessionInfo } from "./auth";
import {
  docFieldsHTML,
  docPath,
  docRowsHTML,
  knowledgeBase,
  RULES_PATH,
  rulesCount,
  validDocName,
  type KnowledgeDoc,
  type KnowledgeView,
} from "./knowledge";
import { wireMdEditor } from "./mdeditor";
import { renderHistory } from "./revisions";
import {
  bindItemList,
  buttonHTML,
  confirmDialog,
  emptyStateHTML,
  mdEditorHTML,
  type ButtonOptions,
} from "./ui";

type Toast = (msg: string, kind?: "ok" | "err" | "info", ms?: number) => void;

export interface KnowledgePanelOpts {
  rulesHost: HTMLElement;
  docsHost: HTMLElement;
  projectID: string;
  toast: Toast;
}

export interface KnowledgePanel {
  load(): Promise<void>;
}

function $<T extends HTMLElement = HTMLElement>(root: HTMLElement, sel: string): T {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`knowledge: no ${sel}`); // i18n-ignore a programming error
  return el;
}

export function mountKnowledge(o: KnowledgePanelOpts): KnowledgePanel {
  const base = knowledgeBase(o.projectID);
  let view: KnowledgeView | null = null;
  let readOnly = true;

  async function load(): Promise<void> {
    o.rulesHost.innerHTML = emptyStateHTML({
      size: "inline",
      loading: true,
      title: t("common.status.loading"),
    });
    try {
      const [v, me] = await Promise.all([api.get<KnowledgeView>(base), sessionInfo()]);
      view = v;
      readOnly = !roleWithin("admin", me?.role);
    } catch (e) {
      o.rulesHost.innerHTML = emptyStateHTML({
        size: "inline",
        tone: "danger",
        title: (e as Error).message,
      });
      o.docsHost.innerHTML = "";
      return;
    }
    renderRules();
    renderDocs();
  }

  function renderRules(): void {
    if (!view) return;
    const v = view;
    o.rulesHost.innerHTML =
      mdEditorHTML({
        path: RULES_PATH,
        pathId: "kn-rules-path",
        textId: "kn-rules",
        stateId: "kn-rules-state",
        value: v.rules,
        readOnly,
        box: true,
        back: false,
        buttons: [
          { label: t("lib.knowledge.history"), icon: "clock", id: "kn-rules-history" },
          {
            label: t("lib.knowledge.export"),
            icon: "download",
            href: `${apiBase()}${base}/agents-md`,
            id: "kn-export",
          },
        ],
        save: { id: "kn-rules-save", disabled: true, hidden: readOnly },
      }) + `<p class="muted kn-count" id="kn-rules-count"></p>`;
    const ta = $<HTMLTextAreaElement>(o.rulesHost, "#kn-rules");
    const count = $(o.rulesHost, "#kn-rules-count");
    const paintCount = () => {
      const c = rulesCount(ta.value, v.rules_max);
      count.textContent = c.text;
      count.classList.toggle("text-danger", c.over);
    };
    paintCount();
    ta.addEventListener("input", paintCount);
    $(o.rulesHost, "#kn-rules-history").addEventListener("click", () => {
      void renderHistory({
        host: o.rulesHost,
        base,
        path: RULES_PATH,
        readOnly,
        onBack: renderRules,
        onRestored: load,
        toast: o.toast,
      });
    });
    if (readOnly) return;
    let original = v.rules;
    wireMdEditor({
      ta,
      saveBtn: $<HTMLButtonElement>(o.rulesHost, "#kn-rules-save"),
      stateEl: $(o.rulesHost, "#kn-rules-state"),
      isCreate: false,
      getOriginal: () => original,
      setOriginal: (s) => {
        original = s;
        v.rules = s;
      },
      save: (text) => api.put(`${base}/rules`, { text }),
      onSaveError: (e) => o.toast((e as Error).message, "err", 5000),
      onSaved: () => o.toast(t("lib.knowledge.rules.saved"), "ok"),
      discardMessage: t("lib.knowledge.discard"),
    });
  }

  function renderDocs(): void {
    if (!view) return;
    const full = view.docs.length >= view.limits.docs;
    const add = readOnly
      ? ""
      : buttonHTML({
          label: t("lib.knowledge.docs.new"),
          icon: "plus",
          size: "sm",
          id: "kn-doc-new",
          disabled: full,
          title: full ? t("lib.knowledge.docs.full", { max: view.limits.docs }) : undefined,
        });
    o.docsHost.innerHTML =
      `<div class="kn-docs-bar"><p class="panel-lede">${t("lib.knowledge.docs.intro")}</p>${add}</div>` +
      `<div class="list kn-docs" id="kn-docs">${docRowsHTML(view)}</div>`;
    bindItemList($(o.docsHost, "#kn-docs"), {
      onPick: (row) => {
        const doc = view?.docs.find((d) => d.name === row.dataset.doc);
        if (doc) openDoc(doc);
      },
    });
    o.docsHost.querySelector("#kn-doc-new")?.addEventListener("click", () => openDoc(null));
  }

  function openDoc(doc: KnowledgeDoc | null): void {
    if (!view) return;
    const isCreate = doc === null;
    const path = doc ? docPath(doc.name) : t("lib.knowledge.docs.new_path");
    const extra: ButtonOptions[] = [];
    if (!isCreate)
      extra.push({ label: t("lib.knowledge.history"), icon: "clock", id: "kn-doc-history" });
    if (!isCreate && !readOnly)
      extra.push({
        label: t("common.buttons.delete"),
        icon: "trash",
        variant: "danger",
        id: "kn-doc-delete",
      });
    o.docsHost.innerHTML =
      (readOnly ? "" : docFieldsHTML(doc, view.limits.description)) +
      mdEditorHTML({
        path,
        pathId: "kn-doc-path",
        textId: "kn-doc-body",
        stateId: "kn-doc-state",
        value: doc?.body ?? "",
        readOnly,
        box: true,
        back: { id: "kn-doc-back" },
        buttons: extra,
        save: { id: "kn-doc-save", disabled: !isCreate, hidden: readOnly },
      });
    const back = $(o.docsHost, "#kn-doc-back");
    if (readOnly) {
      back.addEventListener("click", renderDocs);
    }
    o.docsHost.querySelector("#kn-doc-history")?.addEventListener("click", () => {
      if (!doc) return;
      void renderHistory({
        host: o.docsHost,
        base,
        path: docPath(doc.name),
        readOnly,
        onBack: () => openDoc(doc),
        onRestored: load,
        toast: o.toast,
      });
    });
    o.docsHost.querySelector("#kn-doc-delete")?.addEventListener("click", () => {
      if (!doc) return;
      void (async () => {
        const ok = await confirmDialog({
          title: t("lib.knowledge.docs.delete_title", { name: doc.name }),
          message: t("lib.knowledge.docs.delete_body"),
          confirmLabel: t("common.buttons.delete"),
          danger: true,
        });
        if (!ok) return;
        try {
          await api.del(`${base}/docs/${encodeURIComponent(doc.name)}`);
        } catch (e) {
          o.toast((e as Error).message, "err", 5000);
          return;
        }
        o.toast(t("lib.knowledge.docs.deleted"), "ok");
        await load();
      })();
    });
    if (readOnly) return;
    const desc = $<HTMLInputElement>(o.docsHost, "#kn-doc-desc");
    const saveBtn = $<HTMLButtonElement>(o.docsHost, "#kn-doc-save");
    const ta = $<HTMLTextAreaElement>(o.docsHost, "#kn-doc-body");
    let original = doc?.body ?? "";
    let originalDesc = doc?.description ?? "";
    desc.addEventListener("input", () => {
      saveBtn.disabled = !isCreate && desc.value === originalDesc && ta.value === original;
    });
    wireMdEditor({
      ta,
      saveBtn,
      stateEl: $(o.docsHost, "#kn-doc-state"),
      backBtn: back,
      isCreate,
      getOriginal: () => original,
      setOriginal: (s) => {
        original = s;
        originalDesc = desc.value;
      },
      save: (body) => {
        const name = doc?.name ?? $<HTMLInputElement>(o.docsHost, "#kn-doc-name").value.trim();
        if (!validDocName(name))
          return Promise.reject(new Error(t("lib.knowledge.docs.name_help")));
        return api.put(`${base}/docs/${encodeURIComponent(name)}`, {
          description: desc.value,
          body,
        });
      },
      onSaveError: (e) => o.toast((e as Error).message, "err", 5000),
      onSaved: async () => {
        o.toast(t("lib.knowledge.docs.saved"), "ok");
        await load();
      },
      discardMessage: t("lib.knowledge.discard"),
      onBack: () => {
        renderDocs();
        return Promise.resolve();
      },
    });
  }

  return { load };
}

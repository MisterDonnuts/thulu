import { t } from "../i18n";
import { authorLabel, DEV_MODE_AUTHOR, isViewer, type Viewer } from "./activity";
import { api, ApiError } from "./api";
import { ago } from "./time";
import { buttonHTML } from "./ui/button";
import { calloutEl } from "./ui/callout";

export type TaskText = "title" | "body";

export interface TextVersion {
  version: string;
  by?: string;
  at?: string;
}

export interface TextConflict extends TextVersion {
  current: string;
}

export class StaleText extends Error {
  constructor(public conflict: TextConflict) {
    super("stale text"); // i18n-ignore never shown
    this.name = "StaleText";
  }
}

function conflictsOf(err: unknown): Array<Record<string, unknown>> {
  if (!(err instanceof ApiError) || err.status !== 409) return [];
  const list = (err.body as { conflicts?: unknown } | null | undefined)?.conflicts;
  return Array.isArray(list) ? (list as Array<Record<string, unknown>>) : [];
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

export async function saveTaskText(
  id: string,
  field: TaskText,
  value: string,
  base: string,
): Promise<string> {
  try {
    const saved = await api.patch<{ versions?: Partial<Record<TaskText, TextVersion>> }>(
      `/tasks/${id}`,
      { [field]: value, ...(base ? { base_versions: { [field]: base } } : {}) },
    );
    return saved.versions?.[field]?.version ?? "";
  } catch (err) {
    const c = conflictsOf(err).find((x) => x.field === field);
    if (!c) throw err;
    throw new StaleText({
      current: text(c.current),
      version: text(c.version),
      by: text(c.changed_by) || undefined,
      at: text(c.changed_at) || undefined,
    });
  }
}

export interface SettingConflict {
  setting: string;
  current: unknown;
  version: string;
}

export function settingConflicts(err: unknown): SettingConflict[] {
  return conflictsOf(err)
    .filter((c) => text(c.setting))
    .map((c) => ({ setting: text(c.setting), current: c.current, version: text(c.version) }));
}

export interface ConflictNotice {
  title: string;
  body: string;
  theirs?: string;
  onMine: () => void;
  onTheirs: () => void;
}

export function hideConflict(host: HTMLElement): void {
  host.hidden = true;
  host.replaceChildren();
}

export function showConflict(host: HTMLElement, o: ConflictNotice): void {
  const el = calloutEl({
    tone: "warn",
    icon: "warn",
    title: o.title,
    body: o.body,
    detail:
      o.theirs === undefined
        ? undefined
        : { summary: t("ui.conflict.see"), text: o.theirs || t("ui.conflict.empty") },
    actionsHTML:
      buttonHTML({
        label: t("ui.conflict.theirs"),
        size: "sm",
        variant: "ghost",
        attrs: { "data-conflict-theirs": true },
      }) +
      buttonHTML({
        label: t("ui.conflict.mine"),
        size: "sm",
        attrs: { "data-conflict-mine": true },
      }),
  });
  el.addEventListener("click", (e) => {
    const at = e.target as Element;
    if (at.closest("[data-conflict-mine]")) o.onMine();
    else if (at.closest("[data-conflict-theirs]")) o.onTheirs();
  });
  host.replaceChildren(el);
  host.hidden = false;
}

export function conflictTexts(
  c: { by?: string; at?: string },
  viewer: Viewer | null | undefined,
): { title: string; body: string } {
  const self = isViewer(c.by, viewer);
  return {
    title: self
      ? t("ui.conflict.by_you")
      : c.by && c.by !== DEV_MODE_AUTHOR
        ? t("ui.conflict.by", { who: authorLabel({ author: c.by }, viewer) })
        : t("ui.conflict.by_unknown"),
    body: c.at ? t("ui.conflict.kept_at", { when: ago(c.at) }) : t("ui.conflict.kept"),
  };
}

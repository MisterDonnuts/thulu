import { t } from "../i18n";
import { mediaKind } from "./media";
import { fmtDayClock } from "./time";
import { icoSvg } from "./ui/icon";
import { listRowHTML } from "./ui/list-row";

export interface FileRowInput {
  id: string;
  filename: string;
  mime_type?: string;
  size: number;
  created_at?: string;
}

export function fileIcon(a: Pick<FileRowInput, "mime_type" | "filename">): string {
  const kind = mediaKind(a.mime_type, a.filename);
  if (kind === "video") return "i-play";
  if (kind === "image") return "i-camera";
  return "i-file";
}

export function fileSize(bytes: number): string {
  if (bytes > 1e6) return t("lib.files_view.size.mb", { n: (bytes / 1e6).toFixed(1) });
  return t("lib.files_view.size.kb", { n: Math.max(1, Math.round(bytes / 1e3)) });
}

export function filesNewestFirst<T extends Pick<FileRowInput, "created_at">>(
  files: readonly T[],
): T[] {
  return files
    .map((f, i) => ({ f, i }))
    .sort((a, b) => {
      const x = a.f.created_at ?? "";
      const y = b.f.created_at ?? "";
      if (x !== y) return x < y ? 1 : -1;
      return b.i - a.i;
    })
    .map(({ f }) => f);
}

export function fileRowHTML(a: FileRowInput, origin: string): string {
  const when = a.created_at ? fmtDayClock(a.created_at) : "";
  return listRowHTML({
    size: "sm",
    reveal: true,
    leadHTML: icoSvg(fileIcon(a)),
    title: a.filename,
    mono: true,
    titleAction: true,
    titleAttrs: { "data-file-open": a.id, title: a.filename },
    meta: [origin, when].filter(Boolean).join(" · "),
    aside: fileSize(a.size),
    actions: [
      {
        iconOnly: true,
        icon: "x",
        label: t("tasks.drawer.attachments.delete_label"),
        title: t("tasks.drawer.attachments.delete_title"),
        variant: "ghost",
        cls: "write-only",
        attrs: { "data-file-del": "" },
      },
    ],
  });
}

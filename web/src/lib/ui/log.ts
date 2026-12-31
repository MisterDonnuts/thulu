import { t } from "../../i18n";
import { dayKey, dayLabel, fmtClock, fmtDateClock, fmtDayClock } from "../time";
import { buttonHTML } from "./button";
import { countHTML } from "./count";
import { attrsHTML, esc, type Attrs } from "./dom";
import { foldBodyId, foldIsOpen, setFoldOpen } from "./fold";
import { icoSvg } from "./icon";
import { sectionHeadHTML } from "./panel";
import { tableHTML, type TableColumn, type TableOptions, type TableRow } from "./table";

export interface LogEntry {
  key: string;
  at?: string;
  title: string;
  titleHTML?: string;
  badgeHTML?: string;
  meta?: string;
  detail?: string;
  bodyHTML?: string;
  actionsHTML?: string;
  same?: string;
}

export interface LogPage {
  entries: LogEntry[];
  more: boolean;
}

export interface LogPages {
  entries: () => LogEntry[];
  more: () => boolean;
  older: () => Promise<unknown>;
}

interface LogLook {
  key: string;
  label: string;
  title?: string;
  count?: number | string;
  days?: boolean;
  step?: number;
  emptyHTML?: string;
  cls?: string;
  attrs?: Attrs;
}

interface LogOwnEntries {
  entries: LogEntry[];
  loadMore?: (last: LogEntry) => Promise<LogPage>;
  more?: boolean;
  cut?: number;
  pages?: undefined;
}

interface LogPagedEntries {
  pages: LogPages;
  entries?: undefined;
  loadMore?: undefined;
  more?: undefined;
  cut?: undefined;
}

export type LogOptions = LogLook & (LogOwnEntries | LogPagedEntries);

export const LOG_CHANGE = "log:change";
export const LOG_STEP = 10;
const LONG = 120;

interface LogState {
  shown: number;
  older: LogEntry[];
  more?: boolean;
  busy: boolean;
  failed: boolean;
  options?: LogOptions;
}

const states = new Map<string, LogState>();

function stateOf(key: string): LogState {
  let s = states.get(key);
  if (!s) {
    s = { shown: 0, older: [], busy: false, failed: false };
    states.set(key, s);
  }
  return s;
}

export function forgetLogs(): void {
  states.clear();
}

export interface LogLine {
  entry: LogEntry;
  rest: LogEntry[];
  day: string;
}

export function logLines(entries: LogEntry[], days = true): LogLine[] {
  const lines: LogLine[] = [];
  for (const entry of entries) {
    const day = days && entry.at ? dayKey(entry.at) : "";
    const last = lines.at(-1);
    if (last && entry.same !== undefined && last.entry.same === entry.same && last.day === day) {
      last.rest.push(entry);
    } else {
      lines.push({ entry, rest: [], day });
    }
  }
  return lines;
}

function timeHTML(at: string | undefined, days: boolean): string {
  const d = new Date(at ?? "");
  if (Number.isNaN(d.getTime())) return "";
  const iso = d.toISOString();
  const text = days ? fmtClock(iso) : fmtDayClock(iso);
  return `<time${attrsHTML({ class: "log-time", datetime: at, title: fmtDateClock(iso, "full", true) })}>${esc(text)}</time>`;
}

export const logEntryKey = (log: string, entry: string): string => `${log}:${entry}`;

const isLong = (s: string | undefined) => !!s && (s.length > LONG || s.includes("\n"));

function bodyHTML(line: LogLine, days: boolean): string {
  const { entry, rest } = line;
  if (rest.length) {
    const all = [entry, ...rest];
    const says = (e: LogEntry) => e.detail ?? e.meta ?? e.title;
    const alike = all.every((e) => says(e) === says(entry));
    const rows = all.map(
      (e) =>
        `<li class="log-repeat">${timeHTML(e.at, days)}` +
        `<span class="log-repeat-text">${alike ? "" : esc(says(e))}</span>` +
        (e.actionsHTML ? `<span class="log-actions">${e.actionsHTML}</span>` : "") +
        `</li>`,
    );
    return (
      (alike && entry.detail ? `<p class="log-text">${esc(entry.detail)}</p>` : "") +
      `<ol class="log-repeats">${rows.join("")}</ol>`
    );
  }
  return entry.bodyHTML ?? `<p class="log-text">${esc(entry.detail)}</p>`;
}

function lineHTML(o: LogOptions, line: LogLine, days: boolean, newDay: boolean): string {
  const { entry, rest } = line;
  const times = rest.length + 1;
  const key = logEntryKey(o.key, (rest.at(-1) ?? entry).key);
  const opens = rest.length > 0 || entry.bodyHTML !== undefined || isLong(entry.detail);
  const open = opens && foldIsOpen(key);
  const teaser = entry.detail?.split("\n", 1)[0].slice(0, 240);
  const main =
    (days ? `<span class="log-day">${newDay ? esc(dayLabel(entry.at ?? "")) : ""}</span>` : "") +
    timeHTML(entry.at, days) +
    `<span class="log-main"><span class="log-title">${entry.titleHTML ?? esc(entry.title)}</span>` +
    (entry.badgeHTML ?? "") +
    (rest.length
      ? countHTML(`×${times}`, {
          pill: true,
          size: "sm",
          srLabel: t("ui.log.repeats", { count: times }),
        })
      : "") +
    (entry.meta ? `<span class="log-meta">${esc(entry.meta)}</span>` : "") +
    (teaser ? `<span class="log-teaser">${esc(teaser)}</span>` : "") +
    `</span>`;
  const body = foldBodyId(key);
  const head = opens
    ? `<button${attrsHTML({ type: "button", class: "log-row", "aria-expanded": String(open), "aria-controls": body })}>` +
      `${icoSvg("chevron-right", { size: "sm", cls: "log-caret" })}${main}</button>`
    : `<div class="log-row" tabindex="-1"><span class="log-gap"></span>${main}</div>`;
  const actions =
    entry.actionsHTML && !rest.length
      ? `<span class="log-actions">${entry.actionsHTML}</span>`
      : "";
  return (
    `<li${attrsHTML({ class: "log-entry", "data-log-entry": key })}>` +
    `<div class="log-line">${head}${actions}</div>` +
    (opens
      ? `<div${attrsHTML({ id: body, class: "log-body", hidden: !open })}>${bodyHTML(line, days)}</div>`
      : "") +
    `</li>`
  );
}

function held(o: LogOptions, s: LogState): LogEntry[] {
  if (o.pages) return o.pages.entries();
  if (!s.older.length) return o.entries;
  const fresh = new Set(o.entries.map((e) => e.key));
  return [...o.entries, ...s.older.filter((e) => !fresh.has(e.key))];
}

const hasMore = (o: LogOptions, s: LogState): boolean =>
  o.pages ? o.pages.more() : o.loadMore !== undefined && (s.more ?? o.more ?? false);

const linesOf = (o: LogOptions, s: LogState): LogLine[] => logLines(held(o, s), o.days ?? true);

export interface LogFoot {
  left?: number;
  step?: number;
  server?: boolean;
  busy?: boolean;
  failed?: boolean;
  less?: boolean;
  cut?: number;
}

export function logFootHTML(o: LogFoot): string {
  const { left = 0, step = LOG_STEP, server = false, busy = false } = o;
  const label = busy
    ? t("common.status.loading")
    : left > 0
      ? t("ui.log.more", { count: Math.min(left, step) })
      : t("ui.log.more_server");
  const look = { variant: "ghost", size: "sm" } as const;
  const inner =
    (left > 0 || server
      ? buttonHTML({ ...look, label, disabled: busy, attrs: { "data-log-more": true } })
      : "") +
    (o.less
      ? buttonHTML({ ...look, label: t("ui.log.less"), attrs: { "data-log-less": true } })
      : "") +
    (o.failed ? `<span class="log-failed" role="alert">${esc(t("ui.log.failed"))}</span>` : "") +
    (o.cut ? `<span class="log-note">${esc(t("ui.log.cut", { count: o.cut }))}</span>` : "");
  return inner ? `<div class="log-foot">${inner}</div>` : "";
}

function innerHTML(o: LogOptions, s: LogState): string {
  const days = o.days ?? true;
  const entries = held(o, s);
  if (!entries.length) return o.emptyHTML ?? "";
  const step = o.step ?? LOG_STEP;
  const lines = logLines(entries, days);
  const visible = lines.slice(0, Math.max(s.shown, step));
  const left = lines.length - visible.length;
  const server = hasMore(o, s);
  let day = "";
  let out = "";
  for (const line of visible) {
    out += lineHTML(o, line, days, line.day !== day);
    day = line.day;
  }
  const foot = logFootHTML({
    left,
    step,
    server,
    busy: s.busy,
    failed: s.failed,
    less: visible.length > step,
    cut: left === 0 && !server && o.cut && entries.length >= o.cut ? entries.length : undefined,
  });
  return `<ol${attrsHTML({ class: "log-list", "aria-label": o.label })}>${out}</ol>${foot}`;
}

export function logClasses(cls?: string): string {
  return ["log", cls].filter(Boolean).join(" ");
}

export function logHTML(o: LogOptions): string {
  const s = stateOf(o.key);
  const last = s.options;
  if (s.older.length && last?.entries && o.entries && last !== o) {
    const before = new Set(held(last, s).map((e) => e.key));
    if (o.entries.some((e) => before.has(e.key))) {
      const have = new Set([...o.entries, ...s.older].map((e) => e.key));
      s.older = [...last.entries.filter((e) => !have.has(e.key)), ...s.older];
    } else {
      s.older = [];
      s.more = undefined;
    }
  }
  s.options = o;
  const inner = innerHTML(o, s);
  const own: Attrs = { class: logClasses(o.cls), "data-log": o.key };
  if (!o.title) return `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>${inner}</div>`;
  const headKey = `log:${o.key}`;
  const open = foldIsOpen(headKey, true);
  const box = foldBodyId(headKey);
  return (
    `<div${attrsHTML(own)}${attrsHTML(o.attrs)}>` +
    sectionHeadHTML({
      title: o.title,
      count: o.count ?? held(o, s).length,
      toggle: { controls: box, expanded: open },
    }) +
    `<div${attrsHTML({ id: box, class: "log-box", hidden: !open })}>${inner}</div></div>`
  );
}

function repaint(root: HTMLElement, focus?: string): void {
  const o = states.get(root.dataset.log ?? "")?.options;
  if (!o) return;
  const tpl = document.createElement("template");
  tpl.innerHTML = logHTML(o);
  const next = tpl.content.firstElementChild;
  if (!next) return;
  root.replaceChildren(...next.childNodes);
  if (focus) root.querySelector<HTMLElement>(focus)?.focus();
  changed(root);
}

function changed(root: HTMLElement): void {
  root.dispatchEvent(new CustomEvent(LOG_CHANGE, { bubbles: true }));
}

export function revealLogEntry(log: string, entry: string): HTMLElement | null {
  const root = document.querySelector<HTMLElement>(`[data-log="${CSS.escape(log)}"]`);
  const s = states.get(log);
  const o = s?.options;
  if (!root || !s || !o) return null;
  const lines = linesOf(o, s);
  const at = lines.findIndex((l) => [l.entry, ...l.rest].some((e) => e.key === entry));
  if (at < 0) return null;
  const line = lines[at];
  const step = o.step ?? LOG_STEP;
  if (at >= Math.max(s.shown, step)) s.shown = Math.ceil((at + 1) / step) * step;
  setFoldOpen(logEntryKey(log, (line.rest.at(-1) ?? line.entry).key), true);
  repaint(root);
  return root.querySelectorAll<HTMLElement>(".log-list > .log-entry").item(at);
}

export function focusRow(row: HTMLElement | null | undefined): void {
  if (!row) return;
  if (!row.matches("button")) row.tabIndex = -1;
  row.focus();
}

async function older(o: LogOptions, s: LogState, last: LogEntry): Promise<void> {
  if (o.pages) await o.pages.older();
  else if (o.loadMore) {
    const page = await o.loadMore(last);
    const have = new Set(held(o, s).map((e) => e.key));
    s.older = [...s.older, ...page.entries.filter((e) => !have.has(e.key))];
    s.more = page.more;
  }
}

async function more(root: HTMLElement): Promise<void> {
  const key = root.dataset.log ?? "";
  const s = stateOf(key);
  const o = s.options;
  if (!o || s.busy) return;
  const step = o.step ?? LOG_STEP;
  const lines = linesOf(o, s);
  const before = Math.min(Math.max(s.shown, step), Math.max(lines.length, step));
  const last = lines.at(Math.min(before, lines.length) - 1)?.entry;
  if (!last) return;
  let failed = false;
  s.failed = false;
  if (lines.length <= before && hasMore(o, s)) {
    s.busy = true;
    repaint(root);
    try {
      await older(o, s, held(o, s).at(-1) ?? last);
    } catch {
      failed = true;
    }
    s.busy = false;
    s.failed = failed;
    if (states.get(key) !== s) return;
  }
  if (!failed) s.shown = before + step;
  const live = root.isConnected
    ? root
    : document.querySelector<HTMLElement>(`[data-log="${CSS.escape(key)}"]`);
  if (!live) return;
  repaint(live);
  const at = linesOf(s.options ?? o, s).findIndex((l) =>
    [l.entry, ...l.rest].some((e) => e.key === last.key),
  );
  const rows = Array.from(
    live.querySelectorAll<HTMLElement>(".log-list > .log-entry > .log-line > .log-row"),
  );
  const button = live.querySelector<HTMLElement>("[data-log-more]");
  focusRow(failed ? button : (rows.at(at + 1) ?? button ?? rows.at(at)));
}

export type TablePartOptions = Omit<TableOptions, "bare" | "expandable"> & { step?: number };

const partFootHTML = (rows: number, shown: number, step: number) =>
  logFootHTML({ left: Math.max(0, rows - shown), step, less: Math.min(shown, rows) > step });

export function tablePartHTML(
  cols: TableColumn[],
  rows: TableRow[],
  { step = LOG_STEP, ...table }: TablePartOptions = {},
): string {
  const part = rows.map((r, i) => (i < step ? r : { ...r, attrs: { ...r.attrs, hidden: true } }));
  return (
    `<div data-table-part="${step}">${tableHTML(cols, part, table)}` +
    `<div data-table-part-foot>${partFootHTML(rows.length, step, step)}</div></div>`
  );
}

function resizePart(part: HTMLElement, btn: HTMLElement): void {
  const foot = part.querySelector<HTMLElement>("[data-table-part-foot]");
  if (!foot) return;
  const step = Number(part.dataset.tablePart);
  const rows = Array.from(part.querySelectorAll<HTMLElement>("tbody > tr"));
  const before = rows.filter((r) => !r.hidden).length;
  const less = btn.matches("[data-log-less]");
  const shown = less ? step : before + step;
  rows.forEach((r, i) => (r.hidden = i >= shown));
  foot.innerHTML = partFootHTML(rows.length, shown, step);
  focusRow(less ? foot.querySelector<HTMLElement>("[data-log-more]") : rows[before]);
}

function toggle(log: HTMLElement, btn: HTMLElement, key: string): void {
  const box = document.getElementById(btn.getAttribute("aria-controls") ?? "");
  if (!box) return;
  const open = btn.getAttribute("aria-expanded") !== "true";
  btn.setAttribute("aria-expanded", String(open));
  box.hidden = !open;
  setFoldOpen(key, open);
  changed(log);
}

export function bindLogs(root: Document | HTMLElement = document): void {
  document.addEventListener("astro:after-swap", forgetLogs);
  root.addEventListener("click", (ev) => {
    const el = ev.target as Element;
    const btn = el.closest<HTMLElement>("button");
    if (!btn) return;
    const part = btn.closest<HTMLElement>("[data-table-part]");
    if (part && btn.matches("[data-log-more], [data-log-less]")) return resizePart(part, btn);
    const log = btn.closest<HTMLElement>("[data-log]");
    if (!log) return;
    if (btn.matches("[data-log-more]")) void more(log);
    else if (btn.matches("[data-log-less]")) {
      stateOf(log.dataset.log ?? "").shown = 0;
      repaint(log, "[data-log-more]");
    } else if (btn.matches(".log-row")) {
      const key = btn.closest<HTMLElement>("[data-log-entry]")?.dataset.logEntry;
      if (key) toggle(log, btn, key);
    } else if (btn.matches(".sec-toggle")) toggle(log, btn, `log:${log.dataset.log}`);
  });
}

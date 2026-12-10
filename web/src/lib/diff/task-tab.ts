// A task's Cambios tab: the diff of its branch against the base, per project, with a file tree,
// "Visto" per file and the pending approval at the bottom. The page owns the drawer; this class
// owns the pane (host.pane) and paints into the drawer body's scroll (host.scrollRoot()).

import { t } from "../../i18n";
import { ApiError } from "../api";
import { attrsHTML, confirmDialog, fieldHTML, makeToast } from "../ui";
import { DiffCache, type DiffQuery } from "./fetch";
import {
  buildTree,
  defaultProject,
  foldedByDefault,
  orderedFiles,
  styleForMode,
  totalFiles,
  type DiffFile,
  type DiffPref,
  type DiffProject,
  type DiffResponse,
  type DiffStyle,
  type ModeStyle,
} from "./model";
import { followTarget, leadIn, type Pin } from "./pin";
import { DiffPainter } from "./render";
import { SeenFiles } from "./seen";
import {
  approveBarHTML,
  cardHTML,
  loadFailedHTML,
  loadingHTML,
  pickerHTML,
  projectChipsHTML,
  projectNoticeHTML,
  rangeHTML,
  rangeNoticesHTML,
  snapshotHTML,
  seenCountText,
  sinceBannerHTML,
  summaryBarHTML,
  treeHTML,
  treeNavHTML,
  type CardView,
  type DiffRange,
  type PendingApproval,
} from "./view";

export interface DiffTask {
  id: string;
  project_ids?: string[] | null;
  updated_at?: string;
  status?: string;
}

export interface TaskDiffHost<T extends DiffTask> {
  pane: HTMLElement;
  scrollRoot: () => HTMLElement;
  expanded: () => boolean;
  phone: MediaQueryList;
  readOnly: () => boolean;
  pref: () => DiffPref;
  savePref: (p: DiffPref) => void;
  pendingApproval: (task: T) => PendingApproval | null;
  decide: (id: string, decision: "approved" | "changes_requested", note: string) => Promise<void>;
  onCount: (n: number | null) => void;
  stageLabel: (id: string) => string;
  showTab: (id: string) => void;
}

const STAT_EVERY_MS = 10_000;
const WIDE_PANE_PX = 1200;
const FLASH_MS = 1200;

const toast = makeToast();

function headsSig(r: DiffResponse | null): string {
  return (r?.projects ?? [])
    .map((p) => `${p.project_id}:${p.head.sha}:${p.error?.code ?? ""}`)
    .join("|");
}

function errorText(e: unknown): string {
  if (e instanceof ApiError || e instanceof Error) return e.message;
  return String(e);
}

export class TaskDiffTab<T extends DiffTask> {
  private task: T | null = null;
  private cache = new DiffCache();
  private seen: SeenFiles | null = null;
  private painter = new DiffPainter();
  // Bumps on every task switch so a late answer for the old task is dropped.
  private gen = 0;

  private stat: DiffResponse | null = null;
  private statFor = "";
  private statSig = "";
  private statAt = 0;
  private statTimer: ReturnType<typeof setTimeout> | null = null;
  private statBusy = false;

  private full: DiffResponse | null = null;
  private fullRange: DiffRange = "all";
  private fullErr = "";
  // Each full fetch takes a number; only the latest one's answer is used.
  private fullSeq = 0;

  private visible = false;
  private range: DiffRange = "all";
  private project = "";
  private style: ModeStyle | null = null;
  private open = new Map<string, boolean>();
  private closedDirs = new Set<string>();
  private filter = "";
  private cur = "";
  private pickerOpen = false;
  private wide = false;
  // Path-mode answers ("Mostrar diff", "Cargar el resto"), by range|project|path.
  private loaded = new Map<string, DiffFile>();
  private loading = new Set<string>();
  // Path loads that failed: the card offers a button instead of retrying on every scroll.
  private failed = new Set<string>();
  private painted = new Map<string, string>();

  // The jump in progress (jump()), while it still follows its target.
  private pin: Pin | null = null;
  private io: IntersectionObserver | null = null;
  private spy: IntersectionObserver | null = null;
  private barRO: ResizeObserver | null = null;
  private paneRO: ResizeObserver | null = null;
  private themeMO: MutationObserver | null = null;
  private schemeMQ: MediaQueryList;

  constructor(private readonly host: TaskDiffHost<T>) {
    const pane = host.pane;
    pane.addEventListener("click", (e) => this.onClick(e));
    pane.addEventListener("change", (e) => this.onChange(e));
    pane.addEventListener("input", (e) => this.onInput(e));
    host.phone.addEventListener("change", () => {
      if (this.visible) this.render(true);
    });
    if (typeof ResizeObserver !== "undefined") {
      this.paneRO = new ResizeObserver(() => this.onPaneResize());
      this.paneRO.observe(pane);
    }
    const repaint = () => {
      if (this.visible) this.repaintAll();
    };
    if (typeof MutationObserver !== "undefined") {
      this.themeMO = new MutationObserver(repaint);
      this.themeMO.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    }
    // i18n-ignore a media query
    this.schemeMQ = window.matchMedia("(prefers-color-scheme: light)");
    this.schemeMQ.addEventListener("change", repaint);
  }

  // ---- host API ----

  sync(task: T): void {
    if (task.id !== this.task?.id) this.reset();
    this.task = task;
    if (this.seen?.task !== task.id) this.seen = new SeenFiles(task.id);
    if (!task.project_ids?.length) {
      this.stat = null;
      this.statFor = task.id;
      this.host.onCount(null);
      return;
    }
    if (this.visible && !this.root()) this.show();
    else if (this.visible) this.paintApproveBar();
    const sig = `${task.updated_at ?? ""}|${task.status ?? ""}`;
    if (sig === this.statSig && this.statFor === task.id) return;
    const wait = this.statAt + STAT_EVERY_MS - Date.now();
    if (wait > 0) {
      this.statTimer ??= setTimeout(() => {
        this.statTimer = null;
        if (this.task) this.sync(this.task);
      }, wait);
      return;
    }
    void this.fetchStat(sig);
  }

  show(): void {
    this.visible = true;
    const task = this.task;
    if (!task) return;
    this.syncStyle();
    if (this.full && this.fullRange === this.range) this.render(true);
    else {
      this.full = null;
      this.render(true);
      void this.fetchFull();
    }
    if (!this.stat || this.statFor !== task.id)
      void this.fetchStat(`${task.updated_at ?? ""}|${task.status ?? ""}`);
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.teardownView();
  }

  count(taskId: string): number | null {
    return this.stat && this.statFor === taskId ? totalFiles(this.stat) : null;
  }

  // The drawer closed or moved to another task. The tab stays selected in the drawer, so it
  // remembers being visible and shows the next task on its first sync.
  destroy(): void {
    this.reset();
    this.task = null;
  }

  // ---- data ----

  private reset(): void {
    this.gen++;
    this.teardownView();
    this.host.pane.replaceChildren();
    if (this.statTimer) clearTimeout(this.statTimer);
    this.statTimer = null;
    this.cache.clear();
    this.stat = null;
    this.statFor = "";
    this.statSig = "";
    this.statAt = 0;
    this.statBusy = false;
    this.full = null;
    this.fullErr = "";
    this.fullSeq++;
    this.range = "all";
    this.project = "";
    this.style = null;
    this.open.clear();
    this.closedDirs.clear();
    this.filter = "";
    this.cur = "";
    this.pickerOpen = false;
    this.loaded.clear();
    this.loading.clear();
    this.failed.clear();
    this.seen = null;
  }

  private async fetchStat(sig: string): Promise<void> {
    const task = this.task;
    if (!task || this.statBusy) return;
    this.statBusy = true;
    this.statAt = Date.now();
    const gen = this.gen;
    try {
      const body = await this.cache.get(task.id, { stat: true });
      if (gen !== this.gen) return;
      const before = this.count(task.id);
      this.stat = body;
      this.statFor = task.id;
      this.statSig = sig;
      if (before !== totalFiles(body)) this.host.onCount(totalFiles(body));
      // The approval the range counted from is gone (decided again, or withdrawn).
      const lostSince = !body.mine && this.range === "since";
      if (lostSince) this.range = "all";
      if (this.visible) {
        if (lostSince) {
          this.open.clear();
          this.render(false);
          void this.fetchFull();
        } else if (this.full && headsSig(this.full) !== headsSig(body)) void this.fetchFull(true);
        else if (!this.full) this.render(false);
        else this.paintTopRow();
      }
    } catch {
      // deliberate: the count stays unknown and the tab says why when it is opened
    } finally {
      if (gen === this.gen) this.statBusy = false;
    }
  }

  private query(extra: DiffQuery = {}): DiffQuery {
    return this.range === "since" ? { ...extra, from: "mine" } : extra;
  }

  private async fetchFull(quiet = false): Promise<void> {
    const task = this.task;
    if (!task) return;
    const seq = ++this.fullSeq;
    const range = this.range;
    if (!quiet) {
      this.fullErr = "";
      this.full = null;
    }
    try {
      const body = await this.cache.get(task.id, this.query());
      if (seq !== this.fullSeq) return;
      this.full = body;
      this.fullRange = range;
      this.fullErr = "";
      this.loaded.clear();
      if (!body.projects.some((p) => p.project_id === this.project))
        this.project = defaultProject(body);
      if (this.visible) this.render(true);
    } catch (e) {
      if (seq !== this.fullSeq) return;
      if (!quiet || !this.full) {
        this.fullErr = errorText(e);
        if (this.visible) this.render(true);
      }
    }
  }

  private selected(): DiffProject | null {
    return this.full?.projects.find((p) => p.project_id === this.project) ?? null;
  }

  private key(path: string): string {
    return `${this.range}|${this.project}|${path}`;
  }

  private fileState(f: DiffFile): DiffFile {
    return this.loaded.get(this.key(f.path)) ?? f;
  }

  private viewFiles(): DiffFile[] {
    const p = this.selected();
    if (!p || p.error) return [];
    return orderedFiles(buildTree(p.files)).map((f) => this.fileState(f));
  }

  private isOpen(f: DiffFile): boolean {
    const set = this.open.get(f.path);
    if (set !== undefined) return set;
    return (this.range === "since" || !foldedByDefault(f)) && !this.seen?.isSeen(f);
  }

  private cardView(f: DiffFile): CardView {
    return {
      open: this.isOpen(f),
      seen: !!this.seen?.isSeen(f),
      loading: this.loading.has(this.key(f.path)),
      failed: this.failed.has(this.key(f.path)),
      range: this.range,
      full: this.loaded.has(this.key(f.path)),
      stageLabel: this.host.stageLabel,
      onMachine: !!this.selected()?.snapshot,
    };
  }

  // A patch that is missing or cut, by path mode.
  private async loadPath(path: string): Promise<void> {
    const task = this.task;
    const k = this.key(path);
    if (!task || this.loading.has(k) || this.loaded.has(k)) return;
    const orig = this.selected()?.files.find((f) => f.path === path);
    if (!orig) return;
    this.failed.delete(k);
    this.loading.add(k);
    this.updateCard(path);
    const gen = this.gen;
    try {
      const body = await this.cache.get(task.id, this.query({ project: this.project, path }));
      if (gen !== this.gen) return;
      const got = body.projects.at(0)?.files.at(0);
      this.loaded.set(k, {
        ...orig,
        patch: got?.patch ?? "",
        shown_lines: got?.shown_lines ?? 0,
        truncated: !!got?.truncated,
        omitted: got?.omitted ?? "",
      });
    } catch (e) {
      if (gen !== this.gen) return;
      this.failed.add(k);
      toast(t("tasks.diff.notices.load_failed", { error: errorText(e) }), "err");
    } finally {
      if (gen === this.gen) {
        this.loading.delete(k);
        this.updateCard(path);
      }
    }
  }

  // ---- render ----

  private root(): HTMLElement | null {
    return this.host.pane.querySelector<HTMLElement>(":scope > .df");
  }

  private teardownView(): void {
    this.unpin();
    this.painter.cleanUp();
    this.painted.clear();
    this.io?.disconnect();
    this.spy?.disconnect();
    this.barRO?.disconnect();
    this.io = this.spy = null;
    this.barRO = null;
  }

  private phone(): boolean {
    return this.host.phone.matches;
  }

  private currentStyle(): DiffStyle {
    return this.phone() ? "unified" : (this.style?.style ?? "unified");
  }

  private chipsHTML(): string {
    const src = this.full ?? (this.stat && this.statFor === this.task?.id ? this.stat : null);
    if (!src) return "";
    const selected = this.project || defaultProject(src);
    return projectChipsHTML(src.projects, selected, rangeHTML(this.range, this.stat?.mine));
  }

  private render(keepScroll: boolean): void {
    if (!this.visible || !this.task) return;
    const scroller = this.host.scrollRoot();
    const top = scroller.scrollTop;
    this.teardownView();
    const root = document.createElement("div");
    root.className = "df";
    root.toggleAttribute("data-phone", this.phone());
    root.toggleAttribute("data-wide", this.wide);
    root.innerHTML = this.bodyHTML();
    this.host.pane.replaceChildren(root);
    this.wireView(root);
    if (keepScroll) scroller.scrollTop = top;
  }

  private bodyHTML(): string {
    const chips = this.chipsHTML();
    if (this.fullErr) return chips + loadFailedHTML(this.fullErr);
    if (!this.full) return chips + loadingHTML();
    const p = this.selected();
    if (!p) return chips;
    let html = chips;
    const mine = this.stat?.mine;
    if (this.range === "since" && mine && p.from && !p.error)
      html += sinceBannerHTML(mine, p.from.sha, p.files);
    html += rangeNoticesHTML(p, this.range);
    html += snapshotHTML(p);
    const files = this.viewFiles();
    if (p.error || files.length === 0) {
      const others = this.full.projects
        .filter((o) => o.project_id !== p.project_id && !o.error && o.files.length > 0)
        .map((o) => o.name);
      html += projectNoticeHTML(p, { others, range: this.range, mineLabel: mine?.label ?? "" });
    } else {
      const anyOpen = files.some((f) => this.isOpen(f));
      html += summaryBarHTML(p, files, {
        style: this.currentStyle(),
        phone: this.phone(),
        anyOpen,
      });
      const tree = this.treeInner();
      if (this.phone()) html += pickerHTML(files.length, tree, this.pickerOpen);
      html +=
        `<div class="df-grid">${this.phone() ? "" : treeNavHTML(tree, this.filter)}` +
        `<div class="df-files">${files.map((f) => cardHTML(f, this.cardView(f))).join("")}</div></div>`;
    }
    html += this.approveHTML();
    return html;
  }

  private treeInner(): string {
    const p = this.selected();
    if (!p) return "";
    const seen = this.seen;
    return treeHTML(buildTree(p.files.map((f) => this.fileState(f))), {
      filter: this.phone() ? "" : this.filter,
      closedDirs: this.closedDirs,
      isSeen: (f) => !!seen?.isSeen(f),
      cur: this.cur,
    });
  }

  private allFiles(): DiffFile[] {
    return (this.full?.projects ?? []).flatMap((p) => (p.error ? [] : p.files));
  }

  private approveHTML(): string {
    const task = this.task;
    if (!task || !this.full) return "";
    const files = this.allFiles();
    if (!files.length) return "";
    const a = this.host.pendingApproval(task);
    if (!a) return "";
    const seen = this.seen?.count(files) ?? 0;
    return approveBarHTML(a, seen, files.length, this.host.readOnly());
  }

  private paintApproveBar(): void {
    const root = this.root();
    if (!root || !this.full) return;
    const html = this.approveHTML();
    const old = root.querySelector(":scope > .df-approve");
    if (!html) {
      old?.remove();
      return;
    }
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const el = tpl.content.firstElementChild as HTMLElement;
    if (old) {
      if (old.outerHTML === el.outerHTML) return;
      old.replaceWith(el);
    } else root.append(el);
    this.watchApprove(root);
  }

  private paintTopRow(): void {
    const root = this.root();
    const old = root?.querySelector(":scope > .df-projs");
    const html = this.chipsHTML();
    if (!root || !html) return;
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const el = tpl.content.firstElementChild as HTMLElement;
    if (old) old.replaceWith(el);
    else root.prepend(el);
  }

  private refreshTree(): void {
    const root = this.root();
    if (!root) return;
    const inner = this.treeInner();
    root.querySelectorAll<HTMLElement>("[data-df-tlist]").forEach((el) => {
      el.innerHTML = inner;
    });
  }

  private paintSeenCount(): void {
    const el = this.root()?.querySelector("[data-df-seen-count]");
    if (!el) return;
    const files = this.allFiles();
    el.textContent = seenCountText(this.seen?.count(files) ?? 0, files.length);
  }

  private cardEl(path: string): HTMLElement | null {
    return (
      this.root()?.querySelector<HTMLElement>(`.df-card[data-df-path="${CSS.escape(path)}"]`) ??
      null
    );
  }

  private updateCard(path: string): void {
    const el = this.cardEl(path);
    const orig = this.selected()?.files.find((f) => f.path === path);
    if (!el || !orig) return;
    const f = this.fileState(orig);
    this.painter.release(path);
    this.painted.delete(path);
    this.io?.unobserve(el);
    this.spy?.unobserve(el);
    const tpl = document.createElement("template");
    tpl.innerHTML = cardHTML(f, this.cardView(f));
    const next = tpl.content.firstElementChild as HTMLElement;
    el.replaceWith(next);
    this.io?.observe(next);
    this.spy?.observe(next);
    this.paintFoldAll();
  }

  private paintFoldAll(): void {
    const btn = this.root()?.querySelector<HTMLButtonElement>("[data-df-foldall]");
    if (!btn) return;
    const anyOpen = this.viewFiles().some((f) => this.isOpen(f));
    const label = anyOpen ? t("tasks.diff.fold_all") : t("tasks.diff.unfold_all");
    btn.setAttribute("aria-label", label);
    btn.title = label;
    btn.setAttribute("aria-pressed", String(!anyOpen));
  }

  private async paintCard(el: HTMLElement): Promise<void> {
    const path = el.dataset.dfPath ?? "";
    const orig = this.selected()?.files.find((f) => f.path === path);
    if (!orig) return;
    const f = this.fileState(orig);
    if (!this.isOpen(f)) return;
    if (!f.patch) {
      // A folded-by-default file someone opened: its patch was left out of the full answer.
      if (
        !f.binary &&
        !this.loaded.has(this.key(path)) &&
        !this.failed.has(this.key(path)) &&
        (f.omitted === "generated" || f.omitted === "deleted")
      )
        void this.loadPath(path);
      return;
    }
    const holder = el.querySelector<HTMLElement>("[data-df-holder]");
    if (!holder) return;
    const sig = `${this.currentStyle()}|${this.phone()}|${f.patch.length}`;
    if (this.painted.get(path) === sig && holder.childElementCount > 0) return;
    this.painted.set(path, sig);
    await this.painter.paint(holder, f, {
      style: this.currentStyle(),
      theme: this.themeType(),
      phone: this.phone(),
    });
  }

  private repaintAll(): void {
    const root = this.root();
    if (!root) return;
    this.painted.clear();
    root.querySelectorAll<HTMLElement>(".df-card[data-df-path]").forEach((el) => {
      if (el.querySelector("[data-df-holder] > *")) void this.paintCard(el);
    });
  }

  private themeType(): "light" | "dark" {
    const set = document.documentElement.dataset.theme;
    if (set === "light" || set === "dark") return set;
    return this.schemeMQ.matches ? "light" : "dark";
  }

  // The drawer expanding or shrinking resizes the pane: each mode has its own style.
  private onPaneResize(): void {
    // A client-side navigation removes the page under a live observer: nothing left to size.
    if (!this.host.pane.isConnected) return;
    this.measurePane();
    if (!this.visible || !this.style) return;
    const before = this.style.style;
    this.syncStyle();
    if (this.style.style !== before) this.render(true);
  }

  private syncStyle(): void {
    this.style = styleForMode(this.style, this.host.expanded(), this.host.pref().style);
  }

  private measurePane(): void {
    const w = this.host.pane.clientWidth;
    const wide = w >= WIDE_PANE_PX;
    if (wide === this.wide) return;
    this.wide = wide;
    this.root()?.toggleAttribute("data-wide", wide);
  }

  private wireView(root: HTMLElement): void {
    this.measurePane();
    root.toggleAttribute("data-wide", this.wide);
    const scroller = this.host.scrollRoot();
    const bar = root.querySelector<HTMLElement>(".df-bar");
    const picker = root.querySelector<HTMLElement>(".df-picker");
    const setTops = () => {
      const bh = bar?.offsetHeight ?? 0;
      const ph = picker?.offsetHeight ?? 0;
      const cs = getComputedStyle(scroller);
      root.style.setProperty("--df-pad-t", cs.paddingTop);
      root.style.setProperty("--df-pad-b", cs.paddingBottom);
      root.style.setProperty("--df-bar-h", `${bh}px`);
      root.style.setProperty("--df-fh-top", `${bh + ph}px`);
      root.style.setProperty("--df-view-h", `${scroller.clientHeight}px`);
    };
    setTops();
    if (typeof ResizeObserver !== "undefined") {
      this.barRO = new ResizeObserver(setTops);
      if (bar) this.barRO.observe(bar);
      if (picker) this.barRO.observe(picker);
      this.barRO.observe(scroller);
    }
    this.watchApprove(root);
    if (typeof IntersectionObserver === "undefined") return;
    this.io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) void this.paintCard(e.target as HTMLElement);
      },
      { root: scroller, rootMargin: "600px 0px" },
    );
    this.spy = new IntersectionObserver(
      (entries) => {
        // During a jump the cards scrolling past are not the current file: the target is.
        if (this.pin) return;
        const vis = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
          .at(0);
        if (!vis) return;
        this.setCur((vis.target as HTMLElement).dataset.dfPath ?? "");
      },
      { root: scroller, rootMargin: "-60px 0px -70% 0px" },
    );
    root.querySelectorAll<HTMLElement>(".df-card[data-df-path]").forEach((el) => {
      this.io?.observe(el);
      this.spy?.observe(el);
    });
  }

  private watchApprove(root: HTMLElement): void {
    const bar = root.querySelector<HTMLElement>(":scope > .df-approve");
    root.style.setProperty("--df-approve-h", `${bar?.offsetHeight ?? 0}px`);
  }

  private setCur(path: string): void {
    if (!path || path === this.cur) return;
    this.cur = path;
    const root = this.root();
    if (!root) return;
    root.querySelectorAll(".df-tn.is-cur").forEach((x) => x.classList.remove("is-cur"));
    root
      .querySelectorAll(`.df-tn[data-df-file="${CSS.escape(path)}"]`)
      .forEach((x) => x.classList.add("is-cur"));
  }

  private jump(path: string): void {
    const orig = this.selected()?.files.find((f) => f.path === path);
    if (!orig) return;
    if (!this.isOpen(this.fileState(orig))) {
      this.open.set(path, true);
      this.updateCard(path);
    }
    const el = this.cardEl(path);
    if (!el) return;
    // i18n-ignore a media query
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (smooth) {
      const scroller = this.host.scrollRoot();
      const gap = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += leadIn(gap, scroller.clientHeight);
    }
    el.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
    el.classList.add("is-flash");
    setTimeout(() => el.classList.remove("is-flash"), FLASH_MS);
    this.setCur(path);
    this.pinTo(path);
  }

  // Cards paint lazily as they near the viewport, and a painted card can be thousands of pixels
  // taller than its placeholder: follow the target until the cards settle (pin.ts).
  private pinTo(path: string): void {
    this.unpin();
    const files = this.root()?.querySelector<HTMLElement>(".df-files");
    if (!files) return;
    const pin = followTarget({
      scroller: this.host.scrollRoot(),
      watched: files,
      target: () => this.cardEl(path),
      onStop: () => {
        if (this.pin === pin) this.pin = null;
      },
    });
    this.pin = pin;
  }

  private unpin(): void {
    const pin = this.pin;
    this.pin = null;
    pin?.stop();
  }

  // ---- events ----

  private onClick(e: Event): void {
    const target = e.target as HTMLElement;
    const el = target.closest<HTMLElement>(
      "[data-df-project], [data-df-foldall], [data-df-pick], [data-df-dir], [data-df-file], [data-df-toggle], [data-df-load], [data-df-activity], [data-df-retry], [data-df-request], [data-df-approve]",
    );
    if (!el || !this.host.pane.contains(el)) return;
    const d = el.dataset;
    if (d.dfProject !== undefined) {
      if (d.dfProject === this.project) return;
      this.project = d.dfProject;
      this.cur = "";
      this.render(false);
      return;
    }
    if (d.dfFoldall !== undefined) {
      const files = this.viewFiles();
      const anyOpen = files.some((f) => this.isOpen(f));
      for (const f of files) this.open.set(f.path, !anyOpen);
      this.render(true);
      return;
    }
    if (d.dfPick !== undefined) {
      this.pickerOpen = !this.pickerOpen;
      const root = this.root();
      root?.querySelector(".df-picker")?.classList.toggle("is-open", this.pickerOpen);
      root?.querySelector(".df-picker .df-sheet")?.toggleAttribute("hidden", !this.pickerOpen);
      el.setAttribute("aria-expanded", String(this.pickerOpen));
      return;
    }
    if (d.dfDir !== undefined) {
      if (this.closedDirs.has(d.dfDir)) this.closedDirs.delete(d.dfDir);
      else this.closedDirs.add(d.dfDir);
      this.refreshTree();
      return;
    }
    if (d.dfFile !== undefined) {
      if (this.pickerOpen) {
        this.pickerOpen = false;
        const root = this.root();
        root?.querySelector(".df-picker")?.classList.remove("is-open");
        root?.querySelector(".df-picker .df-sheet")?.setAttribute("hidden", "");
        root?.querySelector("[data-df-pick]")?.setAttribute("aria-expanded", "false");
      }
      this.jump(d.dfFile);
      return;
    }
    if (d.dfActivity !== undefined) {
      this.host.showTab("timeline");
      return;
    }
    if (d.dfRetry !== undefined) {
      this.fullErr = "";
      this.render(false);
      void this.fetchFull();
      return;
    }
    if (d.dfRequest !== undefined) {
      void this.requestChanges();
      return;
    }
    if (d.dfApprove !== undefined) {
      const a = this.task && this.host.pendingApproval(this.task);
      if (a && !a.checksHold) void this.host.decide(a.id, "approved", "");
      return;
    }
    const card = el.closest<HTMLElement>(".df-card[data-df-path]");
    const path = card?.dataset.dfPath;
    if (!path) return;
    if (d.dfToggle !== undefined) {
      const orig = this.selected()?.files.find((f) => f.path === path);
      if (!orig) return;
      this.open.set(path, !this.isOpen(this.fileState(orig)));
      this.updateCard(path);
      if (this.open.get(path))
        this.cardEl(path)?.querySelector<HTMLElement>("[data-df-toggle]")?.focus();
      return;
    }
    if (d.dfLoad !== undefined) void this.loadPath(path);
  }

  private onChange(e: Event): void {
    const input = e.target as HTMLInputElement;
    if (!this.host.pane.contains(input)) return;
    if (input.name === "df-range") {
      const next: DiffRange = input.value === "since" ? "since" : "all";
      if (next === this.range) return;
      this.range = next;
      this.open.clear();
      this.cur = "";
      this.full = null;
      this.fullErr = "";
      this.render(false);
      void this.fetchFull();
      return;
    }
    if (input.name === "df-style") {
      const style: DiffStyle = input.value === "split" ? "split" : "unified";
      if (style === this.style?.style) return;
      this.style = { style, expanded: this.host.expanded() };
      this.host.savePref({ style });
      this.repaintAll();
      return;
    }
    if (input.matches("[data-df-seen]")) {
      const path = input.closest<HTMLElement>(".df-card")?.dataset.dfPath ?? "";
      const orig = this.selected()?.files.find((f) => f.path === path);
      if (!orig || !this.seen) return;
      this.seen.set(orig, input.checked);
      // Marking seen folds the card; unmarking leaves it as it is.
      if (input.checked) this.open.set(path, false);
      this.updateCard(path);
      this.cardEl(path)?.querySelector<HTMLInputElement>("[data-df-seen]")?.focus();
      this.refreshTree();
      this.paintSeenCount();
    }
  }

  private onInput(e: Event): void {
    const input = e.target as HTMLInputElement;
    if (input.id !== "df-filter") return;
    this.filter = input.value;
    this.refreshTree();
  }

  private async requestChanges(): Promise<void> {
    const task = this.task;
    const a = task && this.host.pendingApproval(task);
    if (!a) return;
    const field = fieldHTML({
      label: t("tasks.diff.approve.request_label"),
      for: "df-note",
      control: `<textarea${attrsHTML({
        id: "df-note",
        name: "note",
        rows: 4,
        required: true,
        placeholder: t("tasks.diff.approve.request_placeholder"),
      })}></textarea>`,
    });
    await confirmDialog({
      title: t("tasks.diff.approve.request_title", { label: a.label }),
      bodyHTML: field,
      notes: a.effect ? [a.effect] : [],
      confirmLabel: t("tasks.diff.approve.request_changes"),
      icon: "edit",
      idPrefix: "df-confirm",
      action: async (values) => {
        const raw = values.note;
        const note = typeof raw === "string" ? raw.trim() : "";
        if (!note) throw new Error(t("tasks.approvals.note_required"));
        await this.host.decide(a.id, "changes_requested", note);
      },
    });
  }
}

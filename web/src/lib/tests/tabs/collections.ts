// Colecciones: one card per collection. Closed, it says when and where it runs and how its last
// runs went; open, "Cuándo corre" is a sentence of tokens and "Casos" the member list. Every edit
// stays in a draft (orange edge, "Sin guardar") until Guardar cambios.

import { SLOT, t, tParts } from "../../../i18n";
import { reasonLabel } from "../../evidence-view";
import { listOf } from "../../format";
import { badgeHTML, type BadgeTone } from "../../ui/badge";
import { buttonHTML } from "../../ui/button";
import { calloutHTML } from "../../ui/callout";
import { attrsHTML, esc } from "../../ui/dom";
import { emptyStateHTML } from "../../ui/empty";
import { icoSvg } from "../../ui/icon";
import { bindMenu, menuHTML, type MenuEntry, type MenuHandle, type MenuItem } from "../../ui/menu";
import { tagHTML } from "../../ui/tag";
import { makeToast } from "../../ui/toast";
import { searchHTML } from "../../ui/toolbar";
import { tokenHTML } from "../../ui/token";
import {
  createCollection,
  deleteCollection,
  errorCode,
  ERR,
  getCollection,
  getLibrary,
  listCollections,
  runCollection,
  saveCollection,
  type Collection,
  type CollectionCase,
  type CollectionDetail,
  type CollectionMode,
  type EnvRef,
  type LibraryResponse,
  type Outcome,
  type Permission,
  type Square,
  type SquareKind,
} from "../../tests-api";
import {
  changedFields,
  changes,
  cronParts,
  cronTime,
  presetCron,
  DAYS,
  DAYS_LABEL,
  draftOf,
  FAIL_LABEL,
  FAILS,
  fieldsOf,
  inputOf,
  isDirty,
  keyList,
  MODE_LABEL,
  MODES,
  newDraft,
  nextPresetRun,
  nextWhenText,
  patchOf,
  rebase,
  TIME_PRESETS,
  TRIGGER_LABEL,
  TRIGGERS,
  validTime,
  whereLabel,
  cronLabel,
  type Change,
  type Draft,
  type Fields,
  type Lexicon,
} from "../collections-draft";
import type { Mounted, TabDef, TestsCtx } from "../context";
import { envList, folded, scheduleText, whenShort } from "../format";
import { outcomeIconHTML } from "../outcome";
import { routeURL, type TestsRoute } from "../router";
import { isLive, watchBatch } from "../batches";
import { applyIndeterminate, Selection } from "../selection";
import { squareStripHTML } from "../squares";
import { errorText, loadErrorHTML, loadingHTML, staleHTML } from "../view-state";

const SAVED_MS = 4000;
const GROUP_OVER = 12;
const NO_FEATURE = "";

type Tok = "when" | "days" | "time" | "cron" | "where" | "fail" | "mode";

// The daemon refuses a longer name (internal/evidence/collections.go maxCollectionName).
export const NAME_MAX = 80;

interface CardState {
  detail?: CollectionDetail;
  loading?: boolean;
  loadError?: string;
  draft?: Draft;
  renaming?: boolean;
  saving?: boolean;
  conflict?: boolean;
  saveError?: string;
  // Why the name cannot be saved: empty, or another collection of the project has it.
  nameError?: "required" | "taken";
  running?: boolean;
  // Borrar la colección asks in the card's foot before it deletes.
  confirmDelete?: boolean;
  deleting?: boolean;
  // Batches the last Correr ahora queued, until they finish.
  started?: string[];
  saved?: boolean;
}

interface CaseInfo {
  id: string;
  key: string;
  title: string;
  featureId: string;
  featureName: string;
  outcome: Outcome | null;
  safe: boolean;
  /** An archived member stays in a picked list but is skipped at run time. */
  archived: boolean;
}

interface PickerState {
  id: string;
  q: string;
  sel: Selection;
}

export const tab: TabDef = { id: "collections", mount };

// ---------------------------------------------------------------- pure helpers (tested)

const SQUARE_TONE: Record<SquareKind, BadgeTone> = {
  ok: "ok",
  bad: "danger",
  warn: "warn",
  none: "neutral",
};

// "Staging 6/6", "Prod 4/4"; one environment reads just "6/6". Null when nothing ran.
export function lastBadges(
  c: Collection,
): Array<{ label: string; tone: BadgeTone; title: string }> {
  const one = c.last.length === 1;
  return c.last.flatMap((l) => {
    const sq = l.square;
    if (!sq) return [];
    const score = t("tests.collections.card.score", { passed: sq.passed, total: sq.total });
    const env = l.environment.is_production
      ? t("tests.common.env.prod_short")
      : l.environment.label;
    return [
      {
        label: one ? score : t("tests.collections.card.env_score", { env, score }),
        tone: SQUARE_TONE[sq.kind],
        title: t("tests.collections.card.last_run", {
          env: l.environment.label,
          when: whenShort(sq.at),
        }),
      },
    ];
  });
}

// The card's sentence for a set of fields: tokens in the order the language puts them.
export function sentenceParts(f: Fields): string[] {
  if (f.trigger === "deploy")
    return tParts("tests.collections.sentence.deploy", { when: SLOT, where: SLOT, fail: SLOT });
  if (f.trigger === "manual")
    return tParts("tests.collections.sentence.manual", { when: SLOT, where: SLOT, fail: SLOT });
  if (f.cron)
    return tParts("tests.collections.sentence.cron", {
      when: SLOT,
      cron: SLOT,
      where: SLOT,
      fail: SLOT,
    });
  return tParts("tests.collections.sentence.schedule", {
    when: SLOT,
    days: SLOT,
    time: SLOT,
    where: SLOT,
    fail: SLOT,
  });
}

function joinParts(parts: string[], slots: Record<string, string>): string {
  return parts.map((p, i) => (i % 2 ? (slots[p] ?? "") : esc(p))).join("");
}

// The count after a mode change: "(de 6 a 34 casos)", or "(los mismos 6 casos)" when the pick
// starts from what the whole library ran.
export function modeCountsText(from: number, to: number): string {
  return from === to
    ? t("tests.collections.draft.mode_counts_same", { count: to })
    : t("tests.collections.draft.mode_counts", { from, to });
}

// A token that reads as a question ("¿dónde?", "where?") ends the clause itself: the sentence's
// period right after it would read "¿dónde?.".
export function tidyAfterQuestion(parts: string[], slot: string, label: string): string[] {
  if (!label.trimEnd().endsWith("?")) return parts;
  return parts.map((p, i) => (i % 2 === 0 && parts[i - 1] === slot ? p.replace(/^\./, "") : p));
}

// "hoy 23:20: 1/2. EV-5 falló", as the Resumen strips say it.
export function squareTip(sq: Square, now?: Date): string {
  const tip = t("tests.collections.card.square_tip", {
    when: whenShort(sq.at, now),
    passed: sq.passed,
    total: sq.total,
  });
  const keys = [
    ...sq.failed_keys.map((key) => t("tests.collections.card.failed_key", { key })),
    ...sq.blocked_keys.map((key) => t("tests.collections.card.blocked_key", { key })),
  ];
  return keys.length
    ? t("tests.collections.card.square_tip_keys", { tip, keys: listOf(keys) })
    : tip;
}

function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

// Another collection of the project already has this name, ignoring case and spacing (the daemon
// refuses it with a 409 too).
export function nameTaken(
  name: string,
  cols: ReadonlyArray<Pick<Collection, "id" | "name">>,
  selfId = "",
): boolean {
  return takenBy(name, cols, selfId) !== "";
}

// The name of the collection that already has this one, as it is written there ("Smoke" for a
// typed "smoke"); "" when none has it.
export function takenBy(
  name: string,
  cols: ReadonlyArray<Pick<Collection, "id" | "name">>,
  selfId = "",
): string {
  const k = nameKey(name);
  return cols.find((c) => c.id !== selfId && nameKey(c.name) === k)?.name ?? "";
}

// "Ya hay una colección llamada Smoke en este proyecto…", naming the collection that has it. A
// 409 can come before the list shows that collection: then it repeats what the person typed.
export function nameTakenText(
  name: string,
  cols: ReadonlyArray<Pick<Collection, "id" | "name">>,
  selfId = "",
): string {
  return t("tests.collections.name_taken", {
    name: takenBy(name, cols, selfId) || name.trim(),
  });
}

function escRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// "Smoke (copia)", then "Smoke (copia 2)", "Smoke (copia 3)"…: the first name no collection has.
// A copy of a copy counts from the original name, so it reads "Smoke (copia 2)", not
// "Smoke (copia) (copia)". The base is cut so the name fits NAME_MAX.
export function copyName(name: string, taken: readonly string[]): string {
  const make = (base: string, n: number) =>
    n === 1
      ? t("tests.collections.copy_name", { name: base })
      : t("tests.collections.copy_name_n", { name: base, n });
  // Both catalogs write "{name} (copia)" / "{name} (copia {n})": the suffix is what follows the name.
  const one = escRe(make("", 1));
  const many = escRe(make("", 2)).replace("2", "\\d+");
  const base = new RegExp(`^(.+?)(?:${one}|${many})$`).exec(name)?.[1] ?? name;
  const used = new Set(taken.map(nameKey));
  for (let n = 1; ; n++) {
    const room = NAME_MAX - [...make("", n)].length;
    const chars = [...base];
    const cut = chars.length > room ? chars.slice(0, room).join("").trimEnd() : base;
    const candidate = make(cut, n);
    if (!used.has(nameKey(candidate))) return candidate;
  }
}

// The line under the sentence: when it runs next. An unsaved change that moves the next run (the
// trigger, the days, the time, or picking where for a collection that had nowhere to run) reads
// "Si guardás, próxima: …", computed from the draft.
export function nextLine(
  base: Collection,
  f: Fields,
  changed: ReadonlySet<string>,
  isNew: boolean,
  now: Date = new Date(),
): string {
  const whenChanged =
    !isNew &&
    (changed.has("trigger") ||
      changed.has("days") ||
      changed.has("time") ||
      changed.has("schedule") ||
      (changed.has("where") && base.environment_ids.length === 0));
  let when: string;
  if (f.trigger === "manual") return "";
  if (f.trigger === "deploy") {
    const repos = base.deploy_repos;
    when = repos.length
      ? t("tests.collections.next.deploy_of", {
          repos: envList(repos.map((label) => ({ label }))),
        })
      : t("tests.collections.next.deploy");
  } else {
    if (!f.envIds.length) return t("tests.collections.next.no_env");
    if (!whenChanged && !isNew && base.next_run_at)
      when = nextWhenText(new Date(base.next_run_at), now);
    else if (f.cron) return "";
    else when = nextWhenText(nextPresetRun(f.days, f.time, now), now);
  }
  return whenChanged
    ? t("tests.collections.next.if_saved", { when })
    : t("tests.collections.next.line", { when });
}

// "La colección no tiene casos" / "Elegí dónde corre": why Correr ahora is off, or "" when it can run.
export function runBlockedWhy(c: Pick<Collection, "case_count" | "environment_ids">): string {
  if (c.case_count === 0) return t("tests.collections.run.no_cases");
  if (c.environment_ids.length === 0) return t("tests.collections.run.no_env");
  return "";
}

// A batch of this collection started here is still running: its latest squares are not results yet.
export function runningNow(
  c: Pick<Collection, "last" | "squares">,
  live: ReadonlySet<string>,
): boolean {
  if (!live.size) return false;
  return (
    c.last.some((l) => l.square !== null && live.has(l.square.batch_id)) ||
    c.squares.some((sq) => live.has(sq.batch_id))
  );
}

// How many of the listed cases run on production. The daemon counts them only for a collection
// that already targets production (safe_count is 0 otherwise), so a draft that adds production
// to a whole-library collection needs the library rows: null until they are loaded.
export function prodSafeCount(
  mode: Collection["mode"],
  base: Pick<Collection, "environment_ids" | "safe_count">,
  envs: readonly EnvRef[],
  listed: ReadonlyArray<{ safe: boolean }> | null,
): number | null {
  if (listed) return listed.filter((c) => c.safe).length;
  if (mode !== "all") return null;
  const baseHasProd = base.environment_ids.some(
    (id) => envs.find((e) => e.id === id)?.is_production,
  );
  return baseHasProd ? base.safe_count : null;
}

// The picks when the mode changes. A saved whole-library collection keeps no picks, so going
// back to "los casos que elijas" starts from what it ran instead of an empty list; picks the
// draft still holds (pick → all → pick before saving) stay as they were.
export function pickSeed(
  f: Pick<Fields, "mode" | "caseIds">,
  to: CollectionMode,
  ranIds: readonly string[],
): string[] {
  if (to === "pick" && f.mode === "all" && f.caseIds.length === 0) return [...ranIds];
  return f.caseIds;
}

// The dirty foot's first line. "Sigue corriendo como antes" only fits a collection that runs: one
// with no cases or nowhere to run (the seeded nightly) does not run yet.
export function draftChangedText(
  base: Pick<Collection, "case_count" | "environment_ids">,
  count: number,
): string {
  return runBlockedWhy(base)
    ? t("tests.collections.draft.changed_idle", { count })
    : t("tests.collections.draft.changed", { count });
}

// Correr ahora stays off while a run started here has not ended: its batches, before the list
// shows them, or its squares once it does. A second press would queue one more batch per env.
export function runBusy(
  c: Pick<Collection, "last" | "squares">,
  live: ReadonlySet<string>,
  started: readonly string[] = [],
): boolean {
  return started.some((id) => live.has(id)) || runningNow(c, live);
}

// Server order, with the collections created in this visit first, in the order their drafts were.
export function orderedCols(cols: readonly Collection[], top: readonly string[]): Collection[] {
  const first = top.map((id) => cols.find((c) => c.id === id)).filter((c): c is Collection => !!c);
  return [...first, ...cols.filter((c) => !top.includes(c.id))];
}

// The new draft's foot: "Va a correr después de cada deploy en Staging, con 3 casos.", or, with
// nowhere picked, that it will not run until someone picks where (not "en ¿dónde?").
export function newBodyText(f: Fields, envs: readonly EnvRef[], count: number): string {
  if (!f.envIds.some((id) => envs.some((e) => e.id === id)))
    return t("tests.collections.draft.new_body_no_env", { count });
  const when = WILL_RUN[f.trigger](f, whereLabel(f.envIds, envs));
  return t("tests.collections.draft.new_body", { when, count });
}

// A collection belongs to a project: Sin proyecto ("none") lists the old ones but makes none.
export function canCreate(projectId: string): boolean {
  return projectId !== "none";
}

export function introText(projectId: string): string {
  return canCreate(projectId) ? t("tests.collections.intro") : t("tests.collections.intro_none");
}

export function emptyText(projectId: string): { title: string; body: string } {
  return canCreate(projectId)
    ? { title: t("tests.collections.empty.title"), body: t("tests.collections.empty.body") }
    : {
        title: t("tests.collections.empty_none.title"),
        body: t("tests.collections.empty_none.body"),
      };
}

// The Dónde menu with nothing to pick: a project loads its environments in Entornos y cuentas;
// Sin proyecto has none to load.
export function noEnvsText(projectId: string): string {
  return canCreate(projectId)
    ? t("tests.collections.where.no_envs")
    : t("tests.collections.where.no_envs_none");
}

// A collection shows "Ver corridas" only once it has run somewhere.
export function hasRuns(c: Pick<Collection, "squares" | "last">): boolean {
  return c.squares.length > 0 || c.last.some((l) => l.square !== null);
}

// ---------------------------------------------------------------- mount

function mount(host: HTMLElement, ctx: TestsCtx): Mounted {
  let cols: Collection[] = [];
  let envs: EnvRef[] = [];
  let envsLoaded = false;
  let phase: "loading" | "ready" | "error" = "loading";
  let loadErr: unknown = null;
  let stale = false;
  const cards = new Map<string, CardState>();
  const news: string[] = [];
  let newSeq = 0;
  const open = new Set<string>(openParam(ctx.route));
  let picker: PickerState | null = null;
  let library: LibraryResponse | null = null;
  let libraryLoading = false;
  let renderCtl: AbortController | null = null;
  const handles = new Map<string, MenuHandle>();
  let reopen: { tok: string; value: string } | null = null;
  const savedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const runToast = makeToast(6000);
  // Batches started here that have not finished: their squares say "corriendo", not "0/3".
  const live = new Set<string>();
  // Collections created in this visit: on top, where the draft was, also before the list reloads
  // (the daemon stores a created collection first, so the reload keeps them there).
  const createdTop: string[] = [];
  // A card to scroll into view once it is drawn (a duplicate lands on top, maybe above the fold).
  let reveal: string | null = null;

  ctx.signal.addEventListener("abort", () => {
    renderCtl?.abort();
    for (const tm of savedTimers.values()) clearTimeout(tm);
  });

  function card(id: string): CardState {
    let st = cards.get(id);
    if (!st) {
      st = {};
      cards.set(id, st);
    }
    return st;
  }

  // ---------------------------------------------------------------- data

  async function load(): Promise<void> {
    try {
      const [list, res] = await Promise.all([
        ctx.collections.list(),
        envsLoaded ? null : listCollections(ctx.projectId, ctx.tz),
      ]);
      if (ctx.signal.aborted) return;
      if (res) {
        envs = res.environments;
        envsLoaded = true;
      }
      cols = [...list].sort((a, b) => a.position - b.position);
      phase = "ready";
      stale = false;
      ctx.setTabCount("collections", cols.length);
    } catch (err) {
      if (ctx.signal.aborted) return;
      if (phase === "ready") stale = true;
      else {
        phase = "error";
        loadErr = err;
      }
    }
    for (const id of open) if (!isNewId(id)) void loadDetail(id, true);
    // A library loaded earlier may be stale (a case archived or added since): what a
    // whole-library collection counts and lists follows the fresh one.
    if (library) void loadLibrary(true);
    const hand = ctx.takeHandoff("newCollection");
    const fresh =
      hand && phase === "ready" && canCreate(ctx.projectId) ? addNew(hand.caseIds) : null;
    render();
    // As with Nueva colección: the person names the draft first.
    if (fresh) focusName(fresh);
  }

  function focusName(id: string): void {
    const input = host.querySelector<HTMLInputElement>(`[data-tcol-name="${cssEsc(id)}"]`);
    input?.focus();
    input?.select();
  }

  async function loadDetail(id: string, again = false): Promise<void> {
    const st = card(id);
    if (st.loading || (st.detail && !again)) return;
    st.loading = true;
    try {
      const fresh = await getCollection(id);
      if (ctx.signal.aborted) return;
      st.detail = fresh;
      st.loadError = undefined;
      if (st.draft && st.draft.base.version !== fresh.version) st.draft = rebase(st.draft, fresh);
      else if (st.draft) st.draft = { ...st.draft, base: fresh };
    } catch (err) {
      st.loadError = errorText(err);
    } finally {
      st.loading = false;
    }
    render();
  }

  async function loadLibrary(again = false): Promise<void> {
    if ((library && !again) || libraryLoading) return;
    libraryLoading = true;
    try {
      library = await getLibrary(ctx.projectId, "all", "");
    } catch (err) {
      if (!again) ctx.toast(errorText(err), "err");
    } finally {
      libraryLoading = false;
    }
    if (!ctx.signal.aborted) render();
  }

  // Every case the tab knows: library rows first (they carry the feature order), then the
  // collection details.
  function infos(): Map<string, CaseInfo> {
    const out = new Map<string, CaseInfo>();
    if (library) {
      for (const f of library.features)
        for (const c of f.cases)
          out.set(c.id, {
            id: c.id,
            key: c.key,
            title: c.title,
            featureId: f.id,
            featureName: f.name,
            outcome: c.outcome,
            safe: c.safe_for_prod,
            archived: false,
          });
      for (const c of library.no_feature)
        out.set(c.id, {
          id: c.id,
          key: c.key,
          title: c.title,
          featureId: NO_FEATURE,
          featureName: "",
          outcome: c.outcome,
          safe: c.safe_for_prod,
          archived: false,
        });
    }
    for (const st of cards.values())
      for (const c of st.detail?.cases ?? []) if (!out.has(c.id)) out.set(c.id, infoOf(c));
    return out;
  }

  // What a whole-library collection runs: the library rows, or the saved collection's cases
  // until the library loads.
  function allModeIds(st: CardState, base: Collection | undefined): string[] {
    if (library) return libraryIds();
    return base?.mode === "all" ? (st.detail?.cases ?? []).map((c) => c.id) : [];
  }

  function libraryIds(): string[] {
    if (!library) return [];
    return [
      ...library.features.flatMap((f) => f.cases.map((c) => c.id)),
      ...library.no_feature.map((c) => c.id),
    ];
  }

  function lexicon(st: CardState): Lexicon {
    const info = infos();
    return {
      envs,
      keyOf: (id) => info.get(id)?.key ?? id,
      count: (mode, ids) => countOf(st, mode, ids),
    };
  }

  // An archived pick stays a member but does not run, so it counts nowhere (the daemon's
  // case_count leaves it out too).
  function countOf(st: CardState, mode: CollectionMode, ids: string[]): number {
    if (mode === "pick") {
      const info = infos();
      return ids.filter((id) => !info.get(id)?.archived).length;
    }
    if (library) return libraryIds().length;
    const base = st.detail ?? st.draft?.base;
    if (base?.mode === "all") return base.case_count;
    return ctx.project?.library_cases ?? 0;
  }

  // ---------------------------------------------------------------- drafts

  function isNewId(id: string): boolean {
    return id.startsWith("new-");
  }

  function addNew(caseIds: string[]): string {
    const id = `new-${++newSeq}`;
    news.unshift(id);
    const st = card(id);
    st.draft = newDraft({
      projectId: ctx.projectId,
      name: t("tests.collections.new_name"),
      caseIds,
      envs,
    });
    open.add(id);
    if (caseIds.length) void loadLibrary();
    return id;
  }

  function draftFor(id: string): Draft | null {
    const st = card(id);
    if (st.draft) return st.draft;
    const base = st.detail ?? cols.find((c) => c.id === id);
    if (!base) return null;
    st.draft = draftOf(base);
    return st.draft;
  }

  function edit(id: string, fn: (f: Fields) => void): void {
    const d = draftFor(id);
    if (!d) return;
    const cur = { ...d.cur, envIds: [...d.cur.envIds], caseIds: [...d.cur.caseIds] };
    fn(cur);
    card(id).draft = { ...d, cur };
    const st = card(id);
    st.saved = false;
    st.saveError = undefined;
  }

  function discard(id: string): void {
    const st = card(id);
    if (isNewId(id)) {
      news.splice(news.indexOf(id), 1);
      cards.delete(id);
      open.delete(id);
      syncOpen();
    } else {
      st.draft = undefined;
      st.renaming = false;
      st.conflict = false;
      st.saveError = undefined;
      st.nameError = undefined;
    }
    if (picker?.id === id) picker = null;
  }

  // Esc in the name field: a rename closes with the saved name back (the card's other unsaved
  // edits stay) and the focus returns to the card's header; a new draft gets its first name back,
  // selected. Either way the name error goes.
  function cancelName(id: string): void {
    const st = card(id);
    const d = st.draft;
    st.nameError = undefined;
    if (d) {
      edit(id, (f) => {
        f.name = d.base.name;
      });
    }
    if (d?.isNew) {
      render();
      return focusName(id);
    }
    st.renaming = false;
    if (!isDirty(st.draft)) discard(id);
    render();
    host.querySelector<HTMLElement>(`[data-tcol-toggle="${cssEsc(id)}"]`)?.focus();
  }

  function anyDirty(): boolean {
    for (const st of cards.values()) if (isDirty(st.draft)) return true;
    return false;
  }

  // ---------------------------------------------------------------- actions

  async function save(id: string): Promise<void> {
    const st = card(id);
    const d = st.draft;
    if (!d || st.saving) return;
    const nameErr = !d.cur.name.trim()
      ? "required"
      : changedName(d) && nameTaken(d.cur.name, cols, d.isNew ? "" : id)
        ? "taken"
        : undefined;
    if (nameErr) return nameRefused(id, nameErr);
    st.saving = true;
    st.saveError = undefined;
    render();
    try {
      if (d.isNew) {
        const created = await createCollection(ctx.projectId, inputOf(d.cur, ctx.tz));
        createdTop.unshift(created.id);
        news.splice(news.indexOf(id), 1);
        cards.delete(id);
        open.delete(id);
        open.add(created.id);
        card(created.id).saved = true;
        flashSaved(created.id);
      } else {
        const { version, ...patch } = patchOf(d, ctx.tz);
        const saved = await saveCollection(id, version, patch);
        st.draft = undefined;
        st.renaming = false;
        st.conflict = false;
        st.detail = savedDetail(saved, st.detail);
        st.saved = true;
        cols = cols.map((c) => (c.id === id ? saved : c));
        flashSaved(id);
      }
      syncOpen();
      ctx.collections.invalidate();
    } catch (err) {
      if (!d.isNew && errorCode(err) === ERR.collectionChanged) {
        try {
          const fresh = await getCollection(id);
          st.detail = fresh;
          st.draft = rebase(d, fresh);
          st.conflict = true;
        } catch (again) {
          st.saveError = errorText(again);
        }
        ctx.collections.invalidate();
      } else if (errorCode(err) === ERR.collectionNameTaken) {
        // Someone else took the name since the list loaded: same inline error, the list refreshes.
        st.saving = false;
        ctx.collections.invalidate();
        return nameRefused(id, "taken");
      } else {
        st.saveError = errorText(err);
      }
    } finally {
      st.saving = false;
    }
    render();
  }

  function changedName(d: Draft): boolean {
    return d.isNew || nameKey(d.cur.name) !== nameKey(d.base.name);
  }

  // The name field shows why and takes the focus; a rename opens it if it was closed.
  function nameRefused(id: string, why: "required" | "taken"): void {
    const st = card(id);
    st.nameError = why;
    if (!st.draft?.isNew) st.renaming = true;
    render();
    host.querySelector<HTMLInputElement>(`[data-tcol-name="${cssEsc(id)}"]`)?.focus();
  }

  // The saved collection with the member rows the tab already knows, until the detail reloads.
  function savedDetail(saved: Collection, old: CollectionDetail | undefined): CollectionDetail {
    const info = infos();
    const cases: CollectionCase[] =
      saved.mode === "all" && old?.mode === "all"
        ? old.cases
        : saved.case_ids
            .map((id) => info.get(id))
            .filter((ci): ci is CaseInfo => !!ci)
            .map((ci) => ({
              id: ci.id,
              key: ci.key,
              title: ci.title,
              feature_id: ci.featureId,
              feature_name: ci.featureName,
              outcome: ci.outcome,
              safe_for_prod: ci.safe,
              state: "library",
            }));
    return { ...saved, cases };
  }

  function flashSaved(id: string): void {
    clearTimeout(savedTimers.get(id));
    savedTimers.set(
      id,
      setTimeout(() => {
        const st = cards.get(id);
        if (st) st.saved = false;
        if (!ctx.signal.aborted) render();
      }, SAVED_MS),
    );
  }

  async function run(id: string): Promise<void> {
    const st = card(id);
    const c = cols.find((x) => x.id === id);
    if (!c || st.running || runBusy(c, live, st.started)) return;
    st.running = true;
    render();
    try {
      const res = await runCollection(id);
      st.started = res.batches.map((b) => b.id);
      for (const b of res.batches) watchLive(b.id);
      const ran = res.batches.map((b) => b.environment_label).filter(Boolean);
      const where = ran.length ? envList(ran.map((label) => ({ label }))) : envList(c.environments);
      const href = routeURL({
        project: ctx.projectId,
        tab: "runs",
        params: { collection_id: id },
      });
      runToast(t("tests.collections.run.started", { name: c.name, where }), "ok", 6000, {
        href,
        label: t("tests.collections.run.see_runs"),
      });
      for (const s of res.skipped)
        ctx.toast(
          t("tests.collections.run.skipped", { where: s.environment.label, error: s.error }),
          "warn",
        );
      ctx.collections.invalidate();
    } catch (err) {
      ctx.toast(errorText(err), "err");
    } finally {
      st.running = false;
    }
    render();
  }

  function watchLive(batchId: string): void {
    if (live.has(batchId)) return;
    live.add(batchId);
    watchBatch(batchId, ctx.signal, (b) => {
      if (isLive(b)) return;
      live.delete(batchId);
      ctx.collections.invalidate();
      render();
    });
  }

  async function duplicate(id: string): Promise<void> {
    const src = card(id).detail ?? cols.find((c) => c.id === id);
    if (!src) return;
    const f = fieldsOf(src);
    const taken = cols.map((c) => c.name);
    // The list may be stale (a copy made in another tab): a 409 on the name tries the next number.
    for (let tries = 0; tries < 5; tries++) {
      f.name = copyName(src.name, taken);
      try {
        const created = await createCollection(ctx.projectId, inputOf(f, ctx.tz));
        // Placed like a new collection, on top, and brought into view once drawn: the person
        // sees the copy, and the focus goes to its header.
        createdTop.unshift(created.id);
        open.add(created.id);
        reveal = created.id;
        syncOpen();
        ctx.collections.invalidate();
        ctx.toast(t("tests.collections.duplicated", { name: created.name }), "ok");
        return;
      } catch (err) {
        if (errorCode(err) !== ERR.collectionNameTaken) {
          ctx.toast(errorText(err), "err");
          return;
        }
        taken.push(f.name);
      }
    }
    ctx.toast(t("tests.collections.name_taken", { name: f.name }), "err");
  }

  // Más → Borrar la colección: the foot turns into the question, with the focus on Cancelar.
  function askDelete(id: string): void {
    card(id).confirmDelete = true;
    render();
    host.querySelector<HTMLElement>(`[data-tcol-del-cancel="${cssEsc(id)}"]`)?.focus();
  }

  function cancelDelete(id: string): void {
    card(id).confirmDelete = false;
    render();
    host.querySelector<HTMLElement>(`[data-tcol-tok="${cssEsc(`${id}:more`)}"]`)?.focus();
  }

  async function remove(id: string): Promise<void> {
    const c = cols.find((x) => x.id === id);
    const st = card(id);
    if (!c || st.deleting) return;
    // Where the focus goes once the card is gone: the next card, else the one before, else
    // Nueva colección.
    const order = [...news, ...orderedCols(cols, createdTop).map((x) => x.id)];
    const at = order.indexOf(id);
    const after = at + 1 < order.length ? order[at + 1] : at > 0 ? order[at - 1] : "";
    st.deleting = true;
    render();
    try {
      await deleteCollection(id);
    } catch (err) {
      st.deleting = false;
      ctx.toast(errorText(err), "err");
      render();
      host.querySelector<HTMLElement>(`[data-tcol-del-ok="${cssEsc(id)}"]`)?.focus();
      return;
    }
    cards.delete(id);
    open.delete(id);
    const top = createdTop.indexOf(id);
    if (top >= 0) createdTop.splice(top, 1);
    cols = cols.filter((x) => x.id !== id);
    ctx.setTabCount("collections", cols.length);
    syncOpen();
    ctx.collections.invalidate();
    ctx.toast(t("tests.collections.delete.deleted", { name: c.name }), "ok");
    render();
    const nextHead = after
      ? host.querySelector<HTMLElement>(`[data-tcol-toggle="${cssEsc(after)}"]`)
      : null;
    (nextHead ?? host.querySelector<HTMLElement>("[data-tcol-new]"))?.focus();
  }

  function syncOpen(): void {
    const ids = [...open].filter((id) => !isNewId(id));
    const cur = openParam(ctx.route);
    if (ids.join(",") === cur.join(",")) return;
    ctx.go(
      { tab: "collections", params: ids.length ? { open: ids.join(",") } : {} },
      { replace: true },
    );
  }

  function toggle(id: string): void {
    if (open.has(id)) {
      open.delete(id);
      card(id).confirmDelete = false;
      if (picker?.id === id) picker = null;
    } else {
      open.add(id);
      if (!isNewId(id)) void loadDetail(id);
    }
    syncOpen();
    render();
  }

  // ---------------------------------------------------------------- render

  function render(): void {
    if (ctx.signal.aborted) return;
    const focus = focusOf(host);
    renderCtl?.abort();
    renderCtl = new AbortController();
    handles.clear();
    host.innerHTML = pageHTML();
    applyIndeterminate(host);
    bindTokens(renderCtl.signal);
    restoreFocus(host, focus);
    if (reveal) {
      const el = host.querySelector<HTMLElement>(`[data-tcol-card="${cssEsc(reveal)}"]`);
      if (el) {
        reveal = null;
        revealCard(el);
      }
    }
    if (reopen) {
      const r = reopen;
      reopen = null;
      const h = handles.get(r.tok);
      if (h) {
        h.open();
        host
          .querySelector<HTMLElement>(
            `[data-tcol-menu="${cssEsc(r.tok)}"] [data-v="${cssEsc(r.value)}"]`,
          )
          ?.focus();
      }
    }
  }

  // The copy lands on top of the list, maybe above the fold: its header takes the focus and,
  // unless it is already in view, scrolls to the top edge (below the sticky bar, through the
  // card's scroll-margin). "nearest" did nothing while any part of a tall open card showed.
  function revealCard(el: HTMLElement): void {
    const head = el.querySelector<HTMLElement>(".tcol-head") ?? el;
    head.focus({ preventScroll: true });
    if (typeof el.scrollIntoView !== "function") return;
    const margin = Number.parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
    const shown =
      el.getBoundingClientRect().top >= margin &&
      head.getBoundingClientRect().bottom <= window.innerHeight;
    if (!shown) el.scrollIntoView({ block: "start" });
  }

  function pageHTML(): string {
    if (phase === "loading") return loadingHTML("cards");
    if (phase === "error") return loadErrorHTML(loadErr, "data-tcol-retry");
    // Sin proyecto keeps the collections that belong to none (migrated schedules); a new one
    // needs a project to own it and its environments, so there is no Nueva colección here.
    const intro =
      `<div class="tcol-intro"><p class="tcol-intro-text">${esc(introText(ctx.projectId))}</p>` +
      (canCreate(ctx.projectId)
        ? buttonHTML({
            label: t("tests.collections.new"),
            variant: "primary",
            icon: "plus",
            disabled: !ctx.canWrite,
            title: ctx.canWrite ? undefined : t("tests.collections.need_write"),
            attrs: { "data-tcol-new": "" },
          })
        : "") +
      `</div>`;
    const list = [
      ...news.map((id) => cardHTML(id, null)),
      ...orderedCols(cols, createdTop).map((c) => cardHTML(c.id, c)),
    ];
    const body = list.length
      ? `<div class="tcol-list">${list.join("")}</div>`
      : emptyStateHTML({ size: "block", ...emptyText(ctx.projectId) });
    return `${stale ? staleHTML() : ""}${intro}${body}`;
  }

  function canEdit(c: Collection | null): Permission {
    if (!ctx.canWrite) return { allowed: false, reason: "role" };
    return c ? c.can.edit : { allowed: true };
  }

  function permTitle(p: Permission): string | undefined {
    if (p.allowed) return undefined;
    if (!ctx.canWrite) return t("tests.collections.need_write");
    return reasonLabel(p.reason);
  }

  function cardHTML(id: string, c: Collection | null): string {
    const st = card(id);
    const d = st.draft;
    const isNew = isNewId(id);
    const dirty = isDirty(d);
    const isOpen = open.has(id);
    const bodyId = `tcol-body-${id}`;
    const base = c ?? d?.base;
    if (!base) return "";
    const newF = isNew && d ? d.cur : null;
    const name = d ? d.cur.name || base.name : base.name;
    const badge = dirty
      ? badgeHTML(
          isNew ? t("tests.collections.card.unsaved_new") : t("tests.collections.card.unsaved"),
          "warn",
          { shape: "pill", size: "sm" },
        )
      : "";
    // A new draft in "toda la biblioteca" runs the library, not its (empty) pick list.
    const newCount = newF ? countOf(st, newF.mode, newF.caseIds) : 0;
    const summary = newF ? summaryParts(newF, newCount) : closedSummary(base);
    const right = newF ? newRightHTML(newCount) : closedRightHTML(base);
    const head =
      `<button${attrsHTML({
        type: "button",
        class: "tcol-head",
        "data-tcol-toggle": id,
        "data-tcol-focus": `head:${id}`,
        "aria-expanded": isOpen ? "true" : "false",
        "aria-controls": isOpen ? bodyId : undefined,
      })}>` +
      `<span class="tcol-chev" aria-hidden="true">${icoSvg("chevron-right")}</span>` +
      `<span class="tcol-name"><span class="tcol-title"><b>${esc(name)}</b>${badge}</span>` +
      `<span class="tcol-sum tp-meta">${summary.map((p) => `<span>${esc(p)}</span>`).join("")}</span></span>` +
      right +
      `</button>`;
    const cls = ["tcol-card", isOpen && "tcol-open", dirty && "tcol-dirty"]
      .filter(Boolean)
      .join(" ");
    const body = isOpen
      ? `<div class="tcol-body" id="${esc(bodyId)}">${bodyHTML(id, c)}</div>`
      : "";
    return `<section class="${cls}" data-tcol-card="${esc(id)}">${head}${body}</section>`;
  }

  function closedSummary(c: Collection): string[] {
    return [
      scheduleText(c.trigger, c.schedule, c.schedule_tz),
      c.environments.length ? envList(c.environments) : t("tests.collections.where.none"),
      t("tests.collections.card.cases", { count: c.case_count }),
    ];
  }

  function summaryParts(f: Fields, count: number): string[] {
    const when = scheduleText(f.trigger, f.trigger === "schedule" ? presetCron(f) : "", "");
    return [when, whereLabel(f.envIds, envs), t("tests.collections.card.cases", { count })];
  }

  function closedRightHTML(c: Collection): string {
    if (runBusy(c, live, card(c.id).started)) {
      return `<span class="tcol-right">${badgeHTML(t("tests.collections.card.running"), "info", { shape: "pill", size: "sm", pulse: true })}</span>`;
    }
    const badges = lastBadges(c);
    if (!badges.length) {
      const label =
        c.case_count === 0
          ? t("tests.collections.card.empty")
          : t("tests.collections.card.no_runs");
      return `<span class="tcol-right">${badgeHTML(label, "neutral", { shape: "pill", size: "sm" })}</span>`;
    }
    const strip = c.squares.length
      ? squareStripHTML(
          c.squares.slice(-10).map((s) => ({ kind: s.kind, tip: squareTip(s) })),
          { mini: true, label: t("tests.collections.card.squares_label") },
        )
      : "";
    const chips = badges
      .map((b) => badgeHTML(b.label, b.tone, { shape: "pill", size: "sm", title: b.title }))
      .join("");
    return `<span class="tcol-right"><span class="tcol-strip">${strip}</span><span class="tcol-last">${chips}</span></span>`;
  }

  function newRightHTML(count: number): string {
    const label = count ? t("tests.collections.card.no_runs") : t("tests.collections.card.empty");
    return `<span class="tcol-right">${badgeHTML(label, "neutral", { shape: "pill", size: "sm" })}</span>`;
  }

  function bodyHTML(id: string, c: Collection | null): string {
    const st = card(id);
    const d = st.draft;
    const base = d?.base ?? st.detail;
    if (!base) {
      if (st.loadError)
        return `<div class="tcol-sec">${calloutHTML({ tone: "danger", body: st.loadError })}</div>`;
      return `<div class="tcol-sec">${loadingHTML("rows")}</div>`;
    }
    const f = d?.cur ?? fieldsOf(base);
    const changed = new Set(d ? changedFields(d) : []);
    const perm = canEdit(c);
    const parts: string[] = [];
    if (d?.isNew || st.renaming) parts.push(nameSectionHTML(id, f, st));
    parts.push(whenSectionHTML(id, base, f, changed, perm, !!d?.isNew));
    parts.push(casesSectionHTML(id, base, f, changed, perm, st));
    parts.push(d && isDirty(d) ? draftFootHTML(id, d, st) : cleanFootHTML(id, c, st));
    return parts.join("");
  }

  function nameSectionHTML(id: string, f: Fields, st: CardState): string {
    const inputId = `tcol-name-${id}`;
    const errId = `${inputId}-err`;
    const msg =
      st.nameError === "taken"
        ? nameTakenText(f.name, cols, isNewId(id) ? "" : id)
        : st.nameError === "required"
          ? t("tests.collections.name_required")
          : "";
    const err = msg ? `<p class="field-error" id="${esc(errId)}">${esc(msg)}</p>` : "";
    return (
      `<section class="tcol-sec"><h4 class="tcol-h"><label for="${esc(inputId)}">${esc(t("tests.collections.name_label"))}</label></h4>` +
      `<input${attrsHTML({
        id: inputId,
        class: "tcol-name-input",
        type: "text",
        value: f.name,
        maxlength: NAME_MAX,
        autocomplete: "off",
        "data-tcol-name": id,
        "data-tcol-focus": `name:${id}`,
        "aria-invalid": st.nameError ? "true" : undefined,
        "aria-describedby": st.nameError ? errId : undefined,
      })}>${err}</section>`
    );
  }

  function tokHTML(
    id: string,
    tok: Tok,
    label: string,
    entries: MenuEntry[],
    o: { changed?: boolean; before?: string; perm: Permission; sm?: boolean },
  ): string {
    const key = `${id}:${tok}`;
    const menuId = `tcol-menu-${id}-${tok}`;
    return tokenHTML({
      label,
      changed: o.changed,
      changedTitle:
        o.changed && o.before ? t("tests.collections.before", { value: o.before }) : undefined,
      disabled: !o.perm.allowed,
      size: o.sm ? "sm" : "md",
      attrs: {
        "data-tcol-tok": key,
        "data-tcol-focus": `t:${key}`,
        "aria-controls": menuId,
        title: o.perm.allowed ? undefined : permTitle(o.perm),
      },
      menuHTML: o.perm.allowed
        ? menuHTML(entries, {
            id: menuId,
            label: TOK_MENU_LABEL[tok](),
            floating: true,
            align: "start",
            attrs: { "data-tcol-menu": key },
          })
        : "",
    });
  }

  function radio<T extends string>(
    values: readonly T[],
    cur: T,
    label: (v: T) => string,
  ): MenuItem[] {
    return values.map((v) => ({
      title: label(v),
      role: "menuitemradio",
      checked: v === cur,
      attrs: { "data-v": v },
    }));
  }

  function whenSectionHTML(
    id: string,
    base: Collection,
    f: Fields,
    changed: Set<string>,
    perm: Permission,
    isNew: boolean,
  ): string {
    const b = fieldsOf(base);
    const slots: Record<string, string> = {
      when: tokHTML(
        id,
        "when",
        TRIGGER_LABEL[f.trigger](),
        radio(TRIGGERS, f.trigger, (v) => TRIGGER_LABEL[v]()),
        {
          changed: changed.has("trigger"),
          before: TRIGGER_LABEL[b.trigger](),
          perm,
        },
      ),
      where: tokHTML(id, "where", whereLabel(f.envIds, envs), whereEntries(f), {
        changed: changed.has("where"),
        before: whereLabel(b.envIds, envs),
        perm,
      }),
      fail: tokHTML(
        id,
        "fail",
        FAIL_LABEL[f.onFail](),
        radio(FAILS, f.onFail, (v) => FAIL_LABEL[v]()),
        {
          changed: changed.has("on_fail"),
          before: FAIL_LABEL[b.onFail](),
          perm,
        },
      ),
      days: tokHTML(
        id,
        "days",
        DAYS_LABEL[f.days](),
        radio(DAYS, f.days, (v) => DAYS_LABEL[v]()),
        {
          changed: changed.has("days"),
          before: DAYS_LABEL[b.days](),
          perm,
        },
      ),
      time: tokHTML(id, "time", f.time, timeEntries(id, f.time), {
        changed: changed.has("time"),
        before: b.time,
        perm,
      }),
      cron: tokHTML(id, "cron", cronLabel(f.cron), cronEntries(f), {
        changed: changed.has("schedule"),
        before: cronLabel(b.cron),
        perm,
      }),
    };
    const parts = tidyAfterQuestion(sentenceParts(f), "where", whereLabel(f.envIds, envs));
    const sentence = joinParts(parts, slots);
    const next = nextLine(base, f, changed, isNew);
    return (
      `<section class="tcol-sec"><h4 class="tcol-h"><span>${esc(t("tests.collections.when_heading"))}</span>` +
      `<span class="tcol-hint">${esc(t("tests.collections.when_hint"))}</span></h4>` +
      `<div class="tcol-sent">${sentence}</div>${next ? `<p class="tcol-next">${esc(next)}</p>` : ""}</section>`
    );
  }

  function whereEntries(f: Fields): MenuEntry[] {
    if (!envs.length) return [{ note: noEnvsText(ctx.projectId) }];
    const only = f.envIds.length === 1 ? f.envIds[0] : "";
    return envs.map((e) => {
      const on = f.envIds.includes(e.id);
      return {
        title: e.label,
        sub: e.is_production ? t("tests.collections.where.prod_sub") : undefined,
        role: "menuitemcheckbox",
        box: true,
        checked: on,
        keepOpen: true,
        disabled: on && e.id === only ? true : undefined,
        attrs: { "data-v": e.id },
      };
    });
  }

  function timeEntries(id: string, cur: string): MenuEntry[] {
    const times: string[] = [...TIME_PRESETS];
    if (!times.includes(cur)) times.push(cur);
    return [
      ...times.map((v): MenuItem => ({
        title: v,
        role: "menuitemradio",
        checked: v === cur,
        attrs: { "data-v": v },
      })),
      { sep: true },
      {
        title: t("tests.collections.time.other"),
        keepOpen: true,
        attrs: { "data-v": "", "data-tcol-other": "" },
      },
      {
        slot: "other",
        html:
          `<div class="tcol-other" hidden><label class="visually-hidden" for="tcol-time-${esc(id)}">${esc(t("tests.collections.time.other_label"))}</label>` +
          `<input type="time" id="tcol-time-${esc(id)}" class="tcol-time" value="${esc(cur)}" data-tcol-time="${esc(id)}"></div>`,
      },
    ];
  }

  function cronEntries(f: Fields): MenuEntry[] {
    return [
      ...DAYS.map((v): MenuItem => ({
        title: DAYS_LABEL[v](),
        role: "menuitemradio",
        checked: false,
        attrs: { "data-v": v },
      })),
      { sep: true },
      {
        title: t("tests.collections.cron_keep", { cron: cronLabel(f.cron) }),
        role: "menuitemradio",
        checked: true,
        attrs: { "data-v": "keep" },
      },
    ];
  }

  // ---------------------------------------------------------------- cases

  function shownCases(
    st: CardState,
    base: Collection,
    f: Fields,
  ): Array<{ info: CaseInfo; state: "" | "add" | "rm" }> {
    const info = infos();
    const b = fieldsOf(base);
    const isNew = !!st.draft?.isNew;
    const ids = f.mode === "all" ? allModeIds(st, base) : f.caseIds;
    const removed =
      !isNew && f.mode === "pick" && b.mode === "pick"
        ? b.caseIds.filter((id) => !f.caseIds.includes(id))
        : [];
    const order = orderOf(st);
    const all = [...ids, ...removed]
      .map((id) => info.get(id) ?? placeholderInfo(id))
      .sort((a, z) => order(a.id) - order(z.id) || keyNum(a.key) - keyNum(z.key));
    return all.map((ci) => ({
      info: ci,
      state: removed.includes(ci.id)
        ? "rm"
        : !isNew && f.mode === "pick" && b.mode === "pick" && !b.caseIds.includes(ci.id)
          ? "add"
          : "",
    }));
  }

  function orderOf(st: CardState): (id: string) => number {
    const pos = new Map<string, number>();
    libraryIds().forEach((id, i) => pos.set(id, i));
    const off = pos.size;
    (st.detail?.cases ?? []).forEach((c, i) => {
      if (!pos.has(c.id)) pos.set(c.id, off + i);
    });
    return (id) => pos.get(id) ?? Number.MAX_SAFE_INTEGER;
  }

  function prodEnvs(f: Fields): EnvRef[] {
    return envs.filter((e) => e.is_production && f.envIds.includes(e.id));
  }

  function casesSectionHTML(
    id: string,
    base: Collection,
    f: Fields,
    changed: Set<string>,
    perm: Permission,
    st: CardState,
  ): string {
    const shown = shownCases(st, base, f);
    const inList = shown.filter((s) => s.state !== "rm");
    const missing = shown.some((s) => !s.info.title);
    if ((missing || (f.mode === "all" && !library && base.mode !== "all")) && !library)
      void loadLibrary();
    const count = countOf(st, f.mode, f.caseIds);
    const b = fieldsOf(base);
    const modeTok = tokHTML(
      id,
      "mode",
      MODE_LABEL[f.mode](),
      radio(MODES, f.mode, (v) => MODE_LABEL[v]()),
      {
        changed: changed.has("mode"),
        before: MODE_LABEL[b.mode](),
        perm,
      },
    );
    const sentence =
      f.mode === "all"
        ? joinParts(tParts("tests.collections.cases.sentence_all", { mode: SLOT }), {
            mode: modeTok,
          })
        : joinParts(tParts("tests.collections.cases.sentence_pick", { mode: SLOT }), {
            mode: modeTok,
          });
    const pickerOpen = picker?.id === id;
    const addBtn =
      f.mode === "pick" && !pickerOpen
        ? buttonHTML({
            label: t("tests.collections.cases.add"),
            icon: "plus",
            disabled: !perm.allowed,
            title: permTitle(perm),
            attrs: { "data-tcol-pick-open": id, "data-tcol-focus": `pick-open:${id}` },
          })
        : "";
    const prods = prodEnvs(f);
    const prodCol = prods.length > 0;
    let prodNote = "";
    if (prodCol && count > 0) {
      // A picked list knows its cases; the whole library needs the library rows.
      const listed =
        f.mode === "pick" || library
          ? inList.filter((x) => !x.info.archived).map((x) => x.info)
          : null;
      const safe = prodSafeCount(f.mode, base, envs, listed);
      if (safe === null) void loadLibrary();
      else
        prodNote = `<p class="tcol-note">${esc(
          t("tests.collections.cases.prod_note", { prod: envList(prods), safe, total: count }),
        )}</p>`;
    }
    const staging = envList(envs.filter((e) => !e.is_production && f.envIds.includes(e.id)));
    const rows = shown.map((s) =>
      caseRowHTML(id, base.name || f.name, s.info, s.state, f.mode, prodCol, staging, perm),
    );
    let list: string;
    if (!shown.length) {
      const empty = libraryEmpty()
        ? t("tests.collections.cases.empty_library")
        : t("tests.collections.cases.empty");
      list = `<div class="tcol-empty">${esc(empty)}</div>`;
    } else if (shown.length > GROUP_OVER) {
      const groups = new Map<string, string[]>();
      shown.forEach((s, i) => {
        const g = s.info.featureName || t("tests.collections.cases.no_feature");
        const arr = groups.get(g) ?? [];
        arr.push(rows[i]);
        groups.set(g, arr);
      });
      list = [...groups]
        .map(
          ([g, rs]) => `<div class="tcol-group" role="presentation">${esc(g)}</div>${rs.join("")}`,
        )
        .join("");
    } else list = rows.join("");
    return (
      `<section class="tcol-sec"><h4 class="tcol-h"><span>${esc(t("tests.collections.cases.heading"))}</span>` +
      `<span class="tcol-count">${count}</span></h4>` +
      `<div class="tcol-tools"><div class="tcol-sent">${sentence}</div>${addBtn}</div>${prodNote}` +
      (pickerOpen ? pickerHTML(id, f, prodCol, staging) : "") +
      `<div class="tcol-cases">${list}</div></section>`
    );
  }

  function libraryEmpty(): boolean {
    if (library) return libraryIds().length === 0;
    return (ctx.project?.library_cases ?? 1) === 0;
  }

  function caseRowHTML(
    id: string,
    colName: string,
    ci: CaseInfo,
    state: "" | "add" | "rm",
    mode: CollectionMode,
    prodCol: boolean,
    staging: string,
    perm: Permission,
  ): string {
    const href = routeURL({ project: ctx.projectId, view: "case", caseRef: ci.key || ci.id });
    let mark = "";
    const archived = ci.archived && state !== "rm";
    if (state === "add")
      mark = badgeHTML(t("tests.collections.cases.new_badge"), "warn", {
        shape: "pill",
        size: "sm",
      });
    else if (archived)
      mark = tagHTML(t("tests.collections.cases.archived"), {
        dashed: true,
        size: "sm",
        title: t("tests.collections.cases.archived_title"),
      });
    else if (prodCol && state !== "rm") mark = prodMarkHTML(ci.safe, staging);
    let act = "";
    if (mode === "pick" && perm.allowed) {
      act =
        state === "rm"
          ? buttonHTML({
              label: t("tests.collections.cases.put_back"),
              variant: "ghost",
              size: "sm",
              attrs: { "data-tcol-back": `${id}:${ci.id}`, "data-tcol-focus": `b:${id}:${ci.id}` },
            })
          : `<span class="tcol-x">${buttonHTML({
              label: t("tests.collections.cases.remove"),
              variant: "ghost",
              size: "sm",
              attrs: {
                "data-tcol-rm": `${id}:${ci.id}`,
                "data-tcol-focus": `x:${id}:${ci.id}`,
                "aria-label": t("tests.collections.cases.remove_aria", {
                  key: ci.key,
                  name: colName,
                }),
              },
            })}</span>`;
    }
    const cls = ["tcol-row", state && `tcol-row-${state}`, archived && "tcol-row-archived"]
      .filter(Boolean)
      .join(" ");
    return (
      `<div class="${cls}">${outcomeIconHTML(archived ? null : ci.outcome)}<span class="tcol-key mono">${esc(ci.key)}</span>` +
      `<a class="tcol-link" href="${esc(href)}">${esc(ci.title || ci.key)}</a>` +
      `<span class="tcol-mark">${mark}</span><span class="tcol-act">${act}</span></div>`
    );
  }

  function prodMarkHTML(safe: boolean, staging: string): string {
    if (safe)
      return tagHTML(t("tests.collections.cases.prod"), {
        dot: "green",
        size: "sm",
        title: t("tests.collections.cases.prod_title"),
      });
    return tagHTML(
      staging
        ? t("tests.collections.cases.staging_only", { where: staging })
        : t("tests.collections.cases.prod_skip"),
      { dashed: true, size: "sm", title: t("tests.collections.cases.staging_only_title") },
    );
  }

  // ---------------------------------------------------------------- picker

  interface PickGroup {
    key: string;
    name: string;
    cases: CaseInfo[];
  }

  function pickGroups(q: string): PickGroup[] {
    if (!library) return [];
    const needle = folded(q.trim());
    const hit = (c: CaseInfo) =>
      !needle || folded(`${c.key} ${c.title} ${c.featureName}`).includes(needle);
    const info = infos();
    const groups: PickGroup[] = library.features
      .filter((f) => f.cases.length)
      .map((f) => ({
        key: f.id,
        name: f.name,
        cases: f.cases
          .map((c) => info.get(c.id))
          .filter((x): x is CaseInfo => !!x)
          .filter(hit),
      }));
    if (library.no_feature.length)
      groups.push({
        key: NO_FEATURE,
        name: t("tests.collections.cases.no_feature"),
        cases: library.no_feature
          .map((c) => info.get(c.id))
          .filter((x): x is CaseInfo => !!x)
          .filter(hit),
      });
    return groups.filter((g) => g.cases.length);
  }

  function pickerHTML(id: string, f: Fields, prodCol: boolean, staging: string): string {
    const P = picker;
    if (!P) return "";
    const search = searchHTML({
      id: `tcol-pick-q-${id}`,
      placeholder: t("tests.collections.picker.search"),
      label: t("tests.collections.picker.search_label"),
      value: P.q,
      kbd: false,
      fluid: true,
      attrs: { "data-tcol-pick-q": id, "data-tcol-focus": `pick-q:${id}` },
    });
    const n = P.sel.size;
    const foot =
      `<div class="tcol-pick-foot"><span class="tcol-pick-count">${esc(
        n
          ? t("tests.collections.picker.chosen", { count: n })
          : t("tests.collections.picker.choose"),
      )}</span>` +
      buttonHTML({
        label: t("tests.common.cancel"),
        attrs: { "data-tcol-pick-cancel": id },
      }) +
      buttonHTML({
        label: n
          ? t("tests.collections.picker.add_n", { count: n })
          : t("tests.collections.picker.add"),
        variant: "primary",
        disabled: n === 0,
        attrs: { "data-tcol-pick-add": id, "data-tcol-focus": `pick-add:${id}` },
      }) +
      `</div>`;
    return (
      `<div class="tcol-pick" role="group" aria-label="${esc(t("tests.collections.picker.label"))}">` +
      `<div class="tcol-pick-head">${search}</div>` +
      `<div class="tcol-pick-list" data-tcol-pick-list="${esc(id)}">${pickListHTML(id, f, prodCol, staging)}</div>${foot}</div>`
    );
  }

  function pickListHTML(id: string, f: Fields, prodCol: boolean, staging: string): string {
    const P = picker;
    if (!P) return "";
    if (!library) return loadingHTML("rows");
    const groups = pickGroups(P.q);
    if (!groups.length) {
      const msg = libraryIds().length
        ? t("tests.collections.picker.no_match")
        : t("tests.collections.picker.library_empty");
      return `<div class="tcol-empty">${esc(msg)}</div>`;
    }
    const members = new Set(f.caseIds);
    return groups
      .map((g) => {
        const free = g.cases.filter((c) => !members.has(c.id)).map((c) => c.id);
        const nIn = g.cases.length - free.length;
        const state = P.sel.groupState(free);
        const box = `<input${attrsHTML({
          type: "checkbox",
          class: "check-input",
          "data-tcol-pg": `${id}:${g.key}`,
          "data-tcol-focus": `g:${id}:${g.key}`,
          "aria-label": t("tests.collections.picker.group_all", { name: g.name }),
          checked: state === "all" && free.length > 0,
          disabled: free.length === 0,
          "data-tp-ind": state === "some" ? "" : undefined,
        })}>`;
        const note = nIn
          ? t("tests.collections.picker.some_in", { count: nIn, total: g.cases.length })
          : t("tests.collections.picker.cases", { count: g.cases.length });
        const head = `<div class="tcol-pg">${box}<span class="tcol-pg-name">${esc(g.name)}</span><span class="tcol-pg-note">${esc(note)}</span></div>`;
        const rows = g.cases
          .map((c) => {
            const isIn = members.has(c.id);
            const mark = isIn
              ? `<span class="tcol-pr-in">${esc(t("tests.collections.picker.already"))}</span>`
              : prodCol && !c.safe
                ? tagHTML(
                    staging
                      ? t("tests.collections.cases.staging_only", { where: staging })
                      : t("tests.collections.cases.prod_skip"),
                    { dashed: true, size: "sm", title: t("tests.collections.picker.unsafe_title") },
                  )
                : "";
            return (
              `<label class="tcol-pr${isIn ? " tcol-pr-is-in" : ""}"><input${attrsHTML({
                type: "checkbox",
                class: "check-input",
                "data-tcol-pk": `${id}:${c.id}`,
                "data-tcol-focus": `k:${id}:${c.id}`,
                checked: isIn || P.sel.has(c.id),
                disabled: isIn,
              })}>` +
              `<span class="tcol-key mono">${esc(c.key)}</span><span class="tcol-pr-title">${esc(c.title)}</span>` +
              `<span class="tcol-mark">${mark}</span></label>`
            );
          })
          .join("");
        return head + rows;
      })
      .join("");
  }

  function repaintPicker(id: string): void {
    const box = host.querySelector<HTMLElement>(`[data-tcol-pick-list="${cssEsc(id)}"]`);
    const d = draftFor(id);
    if (!box || !d) return;
    const prods = prodEnvs(d.cur);
    const staging = envList(envs.filter((e) => !e.is_production && d.cur.envIds.includes(e.id)));
    box.innerHTML = pickListHTML(id, d.cur, prods.length > 0, staging);
    applyIndeterminate(box);
  }

  // ---------------------------------------------------------------- feet

  function changeLineHTML(ch: Change): string {
    const LABEL: Record<Change["field"], () => string> = {
      name: () => t("tests.collections.draft.label.name"),
      trigger: () => t("tests.collections.draft.label.when"),
      where: () => t("tests.collections.draft.label.where"),
      on_fail: () => t("tests.collections.draft.label.fail"),
      schedule: () => t("tests.collections.draft.label.schedule"),
      days: () => t("tests.collections.draft.label.days"),
      time: () => t("tests.collections.draft.label.time"),
      mode: () => t("tests.collections.draft.label.cases"),
      members: () => t("tests.collections.draft.label.cases"),
    };
    const label = `<span class="tcol-chg-label">${esc(LABEL[ch.field]())}</span>`;
    if (ch.field === "members") {
      const parts: string[] = [];
      if (ch.added?.length)
        parts.push(
          t("tests.collections.draft.added", { count: ch.added.length, keys: keyList(ch.added) }),
        );
      if (ch.removed?.length)
        parts.push(
          t("tests.collections.draft.removed", {
            count: ch.removed.length,
            keys: keyList(ch.removed),
          }),
        );
      return `<li>${label} <span class="tcol-chg-parts">${parts.map((p) => `<span>${esc(p)}</span>`).join("")}</span></li>`;
    }
    const counts = ch.field === "mode" ? ` ${esc(modeCountsText(ch.from ?? 0, ch.to ?? 0))}` : "";
    return (
      `<li>${label} <s><span class="visually-hidden">${esc(t("tests.collections.draft.before_sr"))}</span>${esc(ch.before)}</s>` +
      ` <span class="tcol-arrow" aria-hidden="true">${icoSvg("arrow-right")}</span>` +
      `<span class="visually-hidden">${esc(t("tests.collections.draft.after_sr"))}</span> ${esc(ch.after)}${counts}</li>`
    );
  }

  function draftFootHTML(id: string, d: Draft, st: CardState): string {
    let text: string;
    if (d.isNew) {
      const f = d.cur;
      text =
        `<b>${esc(t("tests.collections.draft.new_title"))}</b>` +
        `<span>${esc(newBodyText(f, envs, countOf(st, f.mode, f.caseIds)))}</span>`;
    } else {
      const cs = changes(d, lexicon(st));
      text =
        `<b>${esc(draftChangedText(d.base, cs.length))}</b>` +
        `<ul class="tcol-chgs">${cs.map(changeLineHTML).join("")}</ul>`;
    }
    const conflict = st.conflict
      ? calloutHTML({
          tone: "warn",
          body: t("tests.collections.draft.conflict"),
          cls: "tcol-callout",
        })
      : "";
    const error = st.saveError
      ? calloutHTML({ tone: "danger", body: st.saveError, cls: "tcol-callout" })
      : "";
    const saveLabel = st.saving
      ? t("tests.collections.draft.saving")
      : d.isNew
        ? t("tests.collections.draft.create")
        : t("tests.collections.draft.save");
    return (
      `<div class="tcol-save" role="status"><div class="tcol-save-text">${text}${conflict}${error}</div>` +
      `<div class="tcol-save-acts">` +
      buttonHTML({
        label: t("tests.collections.draft.discard"),
        disabled: st.saving,
        attrs: { "data-tcol-discard": id, "data-tcol-focus": `discard:${id}` },
      }) +
      buttonHTML({
        label: saveLabel,
        variant: "primary",
        disabled: st.saving,
        attrs: { "data-tcol-save": id, "data-tcol-focus": `save:${id}` },
      }) +
      `</div></div>`
    );
  }

  // Borrar la colección, asked in place: what goes away, what stays, Cancelar and Borrar.
  function deleteFootHTML(id: string, c: Collection, st: CardState): string {
    const titleId = `tcol-del-${id}`;
    return (
      `<div class="tcol-save tcol-del" role="group" aria-labelledby="${esc(titleId)}">` +
      `<div class="tcol-save-text"><b id="${esc(titleId)}">${esc(t("tests.collections.delete.title", { name: c.name }))}</b>` +
      `<span>${esc(t("tests.collections.delete.message"))}</span></div>` +
      `<div class="tcol-save-acts">` +
      buttonHTML({
        label: t("tests.common.cancel"),
        disabled: st.deleting,
        attrs: { "data-tcol-del-cancel": id, "data-tcol-focus": `del-cancel:${id}` },
      }) +
      buttonHTML({
        label: st.deleting
          ? t("tests.collections.delete.deleting")
          : t("tests.collections.delete.confirm"),
        variant: "danger",
        disabled: st.deleting,
        attrs: { "data-tcol-del-ok": id, "data-tcol-focus": `del-ok:${id}` },
      }) +
      `</div></div>`
    );
  }

  function cleanFootHTML(id: string, c: Collection | null, st: CardState): string {
    if (!c) return "";
    if (st.confirmDelete) return deleteFootHTML(id, c, st);
    const runPerm: Permission = !ctx.canWrite ? { allowed: false, reason: "role" } : c.can.run;
    // No cases, or nowhere to run (the seeded nightly): off with the reason, before the API says so.
    const why = runBlockedWhy(c);
    const busy = Boolean(st.running) || runBusy(c, live, st.started);
    const runBtn = buttonHTML({
      label: busy ? t("tests.common.running") : t("tests.common.run_now"),
      variant: "primary",
      disabled: Boolean(why) || !runPerm.allowed || busy,
      title: why || permTitle(runPerm),
      attrs: { "data-tcol-run": id },
    });
    const runsHref = routeURL({
      project: ctx.projectId,
      tab: "runs",
      params: { collection_id: id },
    });
    const runs = hasRuns(c)
      ? buttonHTML({
          label: t("tests.collections.run.see_runs"),
          href: runsHref,
          attrs: { "data-tcol-runs": id },
        })
      : "";
    const editPerm = canEdit(c);
    const delPerm: Permission = !ctx.canWrite
      ? { allowed: false, reason: "role" }
      : !ctx.isPerson
        ? { allowed: false, reason: "person" }
        : c.can.delete;
    const moreId = `tcol-more-${id}`;
    const items: MenuEntry[] = [
      {
        title: t("tests.collections.more.rename"),
        disabled: !editPerm.allowed || undefined,
        sub: editPerm.allowed ? undefined : permTitle(editPerm),
        attrs: { "data-v": "rename" },
      },
      {
        title: t("tests.collections.more.duplicate"),
        disabled: !ctx.canWrite || undefined,
        attrs: { "data-v": "duplicate" },
      },
      { sep: true },
      {
        title: t("tests.collections.more.delete"),
        danger: true,
        disabled: !delPerm.allowed || undefined,
        sub: delPerm.allowed
          ? undefined
          : delPerm.reason === "person"
            ? t("tests.common.person_only")
            : permTitle(delPerm),
        attrs: { "data-v": "delete" },
      },
    ];
    const more =
      `<span class="tcol-more">` +
      buttonHTML({
        label: t("tests.collections.more.label"),
        icon: "more",
        attrs: {
          "data-tcol-tok": `${id}:more`,
          "data-tcol-focus": `t:${id}:more`,
          "aria-haspopup": "menu",
          "aria-controls": moreId,
        },
      }) +
      menuHTML(items, {
        id: moreId,
        label: t("tests.collections.more.menu_label"),
        floating: true,
        align: "start",
        attrs: { "data-tcol-menu": `${id}:more` },
      }) +
      `</span>`;
    const saved = st.saved
      ? `<span class="tcol-saved" role="status">${icoSvg("check")}${esc(t("tests.collections.draft.saved"))}</span>`
      : "";
    return `<div class="tcol-foot">${runBtn}${runs}${more}${saved}</div>`;
  }

  // ---------------------------------------------------------------- menus

  function bindTokens(signal: AbortSignal): void {
    for (const trigger of host.querySelectorAll<HTMLElement>("[data-tcol-tok]")) {
      const key = trigger.getAttribute("data-tcol-tok") ?? "";
      const menu = host.querySelector<HTMLElement>(`[data-tcol-menu="${cssEsc(key)}"]`);
      if (!menu || (trigger as HTMLButtonElement).disabled) continue;
      const handle = bindMenu(menu, trigger, {
        signal,
        focus: "checked",
        onSelect: (item) => onMenuPick(key, item),
      });
      handles.set(key, handle);
      const time = menu.querySelector<HTMLInputElement>("[data-tcol-time]");
      if (time) {
        time.addEventListener(
          "keydown",
          (e) => {
            if (
              e.key === "ArrowUp" ||
              e.key === "ArrowDown" ||
              e.key === "ArrowLeft" ||
              e.key === "ArrowRight"
            ) {
              e.stopPropagation();
              return;
            }
            if (e.key !== "Enter") return;
            e.preventDefault();
            e.stopPropagation();
            const v = time.value;
            if (!validTime(v)) return;
            const id = key.slice(0, key.lastIndexOf(":"));
            handle.close(true);
            edit(id, (f) => {
              f.time = v;
              f.cron = "";
            });
            render();
          },
          { signal },
        );
      }
    }
  }

  function onMenuPick(key: string, item: HTMLElement): void {
    const at = key.lastIndexOf(":");
    const id = key.slice(0, at);
    const tok = key.slice(at + 1);
    const v = item.getAttribute("data-v") ?? "";
    switch (tok) {
      case "more":
        if (v === "rename") {
          draftFor(id);
          card(id).renaming = true;
          render();
          focusName(id);
        } else if (v === "duplicate") void duplicate(id);
        else if (v === "delete") askDelete(id);
        return;
      case "when":
        edit(id, (f) => {
          f.trigger = v as Fields["trigger"];
        });
        break;
      case "days":
        edit(id, (f) => {
          f.days = v as Fields["days"];
        });
        break;
      case "time":
        if (item.hasAttribute("data-tcol-other")) {
          const slot = item.parentElement?.querySelector<HTMLElement>(".tcol-other");
          if (slot) {
            slot.hidden = false;
            slot.querySelector<HTMLInputElement>("input")?.focus();
          }
          return;
        }
        edit(id, (f) => {
          f.time = v;
        });
        break;
      case "cron":
        if (v === "keep") return;
        edit(id, (f) => {
          f.time = cronTime(f.cron);
          f.days = v as Fields["days"];
          f.cron = "";
        });
        break;
      case "where":
        edit(id, (f) => {
          f.envIds = f.envIds.includes(v) ? f.envIds.filter((x) => x !== v) : [...f.envIds, v];
        });
        reopen = { tok: key, value: v };
        break;
      case "fail":
        edit(id, (f) => {
          f.onFail = v as Fields["onFail"];
        });
        break;
      case "mode": {
        const st = card(id);
        const runs = allModeIds(st, st.detail ?? st.draft?.base);
        edit(id, (f) => {
          f.caseIds = pickSeed(f, v as CollectionMode, runs);
          f.mode = v as CollectionMode;
        });
        if (v === "all") void loadLibrary();
        if (v === "all" && picker?.id === id) picker = null;
        break;
      }
    }
    render();
  }

  // ---------------------------------------------------------------- events

  function caseTarget(attr: string, el: Element): { id: string; caseId: string } {
    const raw = el.getAttribute(attr) ?? "";
    const at = raw.lastIndexOf(":");
    return { id: raw.slice(0, at), caseId: raw.slice(at + 1) };
  }

  host.addEventListener(
    "click",
    (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>(
        "[data-tcol-toggle],[data-tcol-new],[data-tcol-retry],[data-tcol-rm],[data-tcol-back],[data-tcol-pick-open],[data-tcol-pick-cancel],[data-tcol-pick-add],[data-tcol-discard],[data-tcol-save],[data-tcol-run],[data-tcol-runs],[data-tcol-del-cancel],[data-tcol-del-ok]",
      );
      if (!el || !host.contains(el)) return;
      if ((el as HTMLButtonElement).disabled) return;
      if (el.hasAttribute("data-tcol-toggle"))
        return toggle(el.getAttribute("data-tcol-toggle") ?? "");
      if (el.hasAttribute("data-tcol-new")) {
        const fresh = addNew([]);
        render();
        focusName(fresh);
        return;
      }
      if (el.hasAttribute("data-tcol-retry")) {
        phase = "loading";
        render();
        void load();
        return;
      }
      if (el.hasAttribute("data-tcol-rm")) {
        const { id, caseId } = caseTarget("data-tcol-rm", el);
        edit(id, (f) => {
          f.caseIds = f.caseIds.filter((x) => x !== caseId);
        });
        render();
        host.querySelector<HTMLElement>(`[data-tcol-back="${cssEsc(`${id}:${caseId}`)}"]`)?.focus();
        return;
      }
      if (el.hasAttribute("data-tcol-back")) {
        const { id, caseId } = caseTarget("data-tcol-back", el);
        edit(id, (f) => {
          if (!f.caseIds.includes(caseId)) f.caseIds.push(caseId);
        });
        render();
        host.querySelector<HTMLElement>(`[data-tcol-rm="${cssEsc(`${id}:${caseId}`)}"]`)?.focus();
        return;
      }
      if (el.hasAttribute("data-tcol-pick-open")) {
        const id = el.getAttribute("data-tcol-pick-open") ?? "";
        picker = { id, q: "", sel: new Selection(() => undefined) };
        card(id).saved = false;
        void loadLibrary();
        render();
        host.querySelector<HTMLInputElement>(`[data-tcol-pick-q="${cssEsc(id)}"]`)?.focus();
        return;
      }
      if (el.hasAttribute("data-tcol-pick-cancel")) {
        const id = picker?.id ?? "";
        picker = null;
        render();
        host.querySelector<HTMLElement>(`[data-tcol-pick-open="${cssEsc(id)}"]`)?.focus();
        return;
      }
      if (el.hasAttribute("data-tcol-pick-add")) {
        const P = picker;
        if (!P) return;
        const add = P.sel.ids();
        edit(P.id, (f) => {
          for (const x of add) if (!f.caseIds.includes(x)) f.caseIds.push(x);
        });
        picker = null;
        render();
        host.querySelector<HTMLElement>(`[data-tcol-pick-open="${cssEsc(P.id)}"]`)?.focus();
        return;
      }
      if (el.hasAttribute("data-tcol-discard")) {
        const id = el.getAttribute("data-tcol-discard") ?? "";
        discard(id);
        render();
        host.querySelector<HTMLElement>(`[data-tcol-toggle="${cssEsc(id)}"]`)?.focus();
        return;
      }
      if (el.hasAttribute("data-tcol-save"))
        return void save(el.getAttribute("data-tcol-save") ?? "");
      if (el.hasAttribute("data-tcol-del-cancel"))
        return cancelDelete(el.getAttribute("data-tcol-del-cancel") ?? "");
      if (el.hasAttribute("data-tcol-del-ok"))
        return void remove(el.getAttribute("data-tcol-del-ok") ?? "");
      if (el.hasAttribute("data-tcol-run")) return void run(el.getAttribute("data-tcol-run") ?? "");
      if (el.hasAttribute("data-tcol-runs")) {
        const me = e as MouseEvent;
        if (me.button !== 0 || me.metaKey || me.ctrlKey || me.shiftKey || me.altKey) return;
        e.preventDefault();
        ctx.go({ tab: "runs", params: { collection_id: el.getAttribute("data-tcol-runs") ?? "" } });
      }
    },
    { signal: ctx.signal },
  );

  host.addEventListener(
    "change",
    (e) => {
      const el = e.target as HTMLInputElement;
      const P = picker;
      if (!P) return;
      if (el.hasAttribute("data-tcol-pk")) {
        const { caseId } = caseTarget("data-tcol-pk", el);
        P.sel.toggle(caseId);
        repaintPickerAndFoot(P.id);
      } else if (el.hasAttribute("data-tcol-pg")) {
        const { caseId: groupKey } = caseTarget("data-tcol-pg", el);
        const d = draftFor(P.id);
        const g = pickGroups(P.q).find((x) => x.key === groupKey);
        if (!g || !d) return;
        const members = new Set(d.cur.caseIds);
        P.sel.toggleGroup(g.cases.filter((c) => !members.has(c.id)).map((c) => c.id));
        repaintPickerAndFoot(P.id);
      }
    },
    { signal: ctx.signal },
  );

  host.addEventListener(
    "input",
    (e) => {
      const el = e.target as HTMLInputElement;
      if (el.hasAttribute("data-tcol-pick-q") && picker) {
        picker.q = el.value;
        repaintPicker(picker.id);
        return;
      }
      if (el.hasAttribute("data-tcol-name")) {
        const id = el.getAttribute("data-tcol-name") ?? "";
        edit(id, (f) => {
          f.name = el.value;
        });
        card(id).nameError = undefined;
        render();
      }
    },
    { signal: ctx.signal },
  );

  // Enter in the name field saves and Esc backs out, as the library's rename does.
  host.addEventListener(
    "keydown",
    (e) => {
      const el = e.target as HTMLElement;
      if (e.isComposing || !el.hasAttribute("data-tcol-name")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        return cancelName(el.getAttribute("data-tcol-name") ?? "");
      }
      if (e.key !== "Enter") return;
      e.preventDefault();
      const id = el.getAttribute("data-tcol-name") ?? "";
      if (isDirty(card(id).draft)) return void save(id);
      // A rename that changed nothing just closes the field.
      discard(id);
      render();
      host.querySelector<HTMLElement>(`[data-tcol-toggle="${cssEsc(id)}"]`)?.focus();
    },
    { signal: ctx.signal },
  );

  function repaintPickerAndFoot(id: string): void {
    // The foot's count and button follow the selection; the list keeps its scroll.
    const list = host.querySelector<HTMLElement>(`[data-tcol-pick-list="${cssEsc(id)}"]`);
    const top = list?.scrollTop ?? 0;
    render();
    const again = host.querySelector<HTMLElement>(`[data-tcol-pick-list="${cssEsc(id)}"]`);
    if (again) again.scrollTop = top;
  }

  ctx.collections.onChange(() => {
    void load();
  }, ctx.signal);

  render();
  void load();

  return {
    destroy() {
      renderCtl?.abort();
    },
    onRoute(r: TestsRoute) {
      const want = openParam(r);
      let changed = false;
      for (const id of want)
        if (!open.has(id)) {
          open.add(id);
          void loadDetail(id);
          changed = true;
        }
      for (const id of [...open])
        if (!isNewId(id) && !want.includes(id)) {
          open.delete(id);
          changed = true;
        }
      if (changed) render();
    },
    onEscape() {
      for (const [id, st] of cards)
        if (st.confirmDelete && !st.deleting) {
          cancelDelete(id);
          return true;
        }
      for (const [id, st] of cards)
        if (st.renaming && !st.saving) {
          cancelName(id);
          return true;
        }
      if (picker) {
        const id = picker.id;
        picker = null;
        render();
        host.querySelector<HTMLElement>(`[data-tcol-pick-open="${cssEsc(id)}"]`)?.focus();
        return true;
      }
      return false;
    },
    isDirty: anyDirty,
    refresh() {
      ctx.collections.invalidate();
    },
  };
}

// ---------------------------------------------------------------- module helpers

const TOK_MENU_LABEL: Record<Tok, () => string> = {
  when: () => t("tests.collections.menu.when"),
  days: () => t("tests.collections.menu.days"),
  time: () => t("tests.collections.menu.time"),
  cron: () => t("tests.collections.menu.days"),
  where: () => t("tests.collections.menu.where"),
  fail: () => t("tests.collections.menu.fail"),
  mode: () => t("tests.collections.menu.mode"),
};

const WILL_RUN: Record<Fields["trigger"], (f: Fields, where: string) => string> = {
  deploy: (_f, where) => t("tests.collections.draft.will.deploy", { where }),
  schedule: (f, where) =>
    f.cron
      ? willCron(f.cron, where)
      : t("tests.collections.draft.will.schedule", {
          days: DAYS_LABEL[f.days](),
          time: f.time,
          where,
        }),
  manual: (_f, where) => t("tests.collections.draft.will.manual", { where }),
};

function willCron(cron: string, where: string): string {
  const p = cronParts(cron);
  return p
    ? t("tests.collections.draft.will.schedule", { ...p, where })
    : t("tests.collections.draft.will.cron", { cron, where });
}

function openParam(r: TestsRoute): string[] {
  return (r.params.get("open") ?? "").split(",").filter(Boolean);
}

function infoOf(c: CollectionCase): CaseInfo {
  return {
    id: c.id,
    key: c.key,
    title: c.title,
    featureId: c.feature_id,
    featureName: c.feature_name,
    outcome: c.outcome,
    safe: c.safe_for_prod,
    archived: c.state === "archived",
  };
}

function placeholderInfo(id: string): CaseInfo {
  return {
    id,
    key: "",
    title: "",
    featureId: NO_FEATURE,
    featureName: "",
    outcome: null,
    safe: false,
    archived: false,
  };
}

function keyNum(key: string): number {
  const m = /(\d+)$/.exec(key);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

function cssEsc(s: string): string {
  return typeof CSS !== "undefined" ? CSS.escape(s) : s.replace(/["\\]/g, "\\$&");
}

interface FocusMark {
  key: string;
  start: number | null;
  end: number | null;
}

function focusOf(host: HTMLElement): FocusMark | null {
  const el = document.activeElement as HTMLElement | null;
  if (!el || !host.contains(el)) return null;
  const key = el.getAttribute("data-tcol-focus");
  if (!key) return null;
  const input = el as HTMLInputElement;
  const text = input.tagName === "INPUT" && (input.type === "text" || input.type === "search");
  return {
    key,
    start: text ? input.selectionStart : null,
    end: text ? input.selectionEnd : null,
  };
}

function restoreFocus(host: HTMLElement, f: FocusMark | null): void {
  if (!f) return;
  const el = host.querySelector<HTMLElement>(`[data-tcol-focus="${cssEsc(f.key)}"]`);
  if (!el) return;
  el.focus();
  if (f.start !== null) (el as HTMLInputElement).setSelectionRange(f.start, f.end ?? f.start);
}

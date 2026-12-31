# Components and shared CSS

> The current catalog of components, with the TypeScript twin and the CSS
> class of each, is [`src/components/README.md`](src/components/README.md).
> This file holds the rules behind it: where a style lives and why.

The dashboard is Astro with no UI framework: one inline
`<script type="module">` per page, shared styles in `src/styles/`, and
components in `src/components/`.

## Where a style lives

- **The look of a component: `src/styles/primitives/<family>.css`, global.** One
  file per family, imported by `styles/primitives.css`. Pages rebuild rows,
  badges, buttons and panel bodies with `innerHTML`; Astro scopes a bare
  `<style>` by stamping `data-astro-cid-*` on the elements it finds in the
  template, so a scoped rule would miss everything drawn at runtime. No
  component in `src/components/` has its own `<style>`.
- **Where things go on a page: the page's `<style>` or its area sheet.** Layout
  only (grid, flex, width, gaps from the scale). `npm run ui:check` rejects
  colours, borders, type and raw controls there.

## A family that changes what sits inside it

A page or area sheet never restyles a primitive, but a family sheet may restyle
another family's classes inside its own block when the block changes the
ground they sit on. `styles/primitives/action-bar.css` is the case: the bar is
inverted (`--color-text` fill), so it repaints `.btn` and `.btn-primary`
inside `.action-bar` for that fill, and callers pass ordinary
`buttonHTML()` buttons. The primitives guard skips `styles/primitives/`, so
this is allowed there and nowhere else.

`styles/features/task-drawer.css` and one rule of `chat.css` did it before the
guard read `styles/features/`. `scripts/primitives-guard.exceptions.json` lists
their selectors. It is debt, not permission: a selector can leave the list and
none can join it.

## What the library check holds, and what it cannot

`make ui-check` runs in `make check` and in the PR CI. It fails on:

- a look or a control outside the library that `scripts/ui-debt.json` does not
  name, or a style, tag or property name built where the check cannot read it;
- a file type under `src/` it does not read, or a look inside the library's own
  Astro and TypeScript;
- debt that grew since the merge base, file by file. The check reads the code
  at that commit with today's rules, so what the list said there does not
  matter. A renamed file takes its debt along; a file split in two does not.

On `main` it compares with the previous commit, and CI passes the exact base in
`UI_BASE`. When the base has no list, the commit that brought it is the start:
that is how the first public commit works. With no full git history it fails
instead of passing.

When a new rule finds old code, the output lists it apart. Fix it, or the
owner accepts it with `npm run ui:adopt`, which adds to the debt only what was
already at the base.

A change to the debt, the exceptions, the approvals or the check itself opens
the output with OWNER REVIEW, and the PR carries a warning on each of those
files and a list in the job summary.

**Approvals are not signatures.** An approval is a hash in a file of this
repository, so whoever can push a commit can write one, and can change the
check that reads it. The check makes that visible and cannot prevent it. Only
branch protection on `main` can: a required review from the owner on
`web/scripts/ui-*`, `web/scripts/primitives-guard*`, `web/scripts/css-rules.mjs`,
`.claude/`, `Makefile` and `.github/workflows/`, plus this CI job as a
required check.

## The layer contract

`Layout.astro` pulls the four stylesheets in as cascade layers:

```css
@layer octopus.tokens, octopus.base, octopus.primitives, octopus.page;
@import "../styles/tokens.css" layer(octopus.tokens);
...
```

A layered rule always loses to an unlayered one, whatever the source order.
That matters because the order is not ours to choose: Astro emits a large
page's CSS chunk _before_ the Layout's chunk, so `settings.css` is linked ahead
of `Layout.css` and a plain `.page { max-width: 1180px }` in the shared sheet
would have overridden settings' own. With layers, every page's
`<style is:global>` beats the shared base by construction.

The four sheets, in layer order:

| File                    | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `styles/tokens.css`     | Three layers. Theme: every colour, shadow and glow by role (`--color-*`, `--shadow-*`, `--glow-*`, `--tag-*`, `--brand-*`, `--viz-*`), dark is the base and the light theme redefines the whole block (twice: `data-theme="light"` and a light OS). Scale: type, space, radii, motion, z-index, fonts. Aliases: `--surface-*`, `--fg-*`, `--line*`, `--accent*`, the status names and the compatibility block, all pointing at the theme. Plus the `prefers-reduced-motion` block. |
| `styles/base.css`       | Reset, `html`/`body`, the mono face, focus ring, selection, scrollbars, the `octopus-*` keyframes, `.ico`, `.muted`, `.mono`, `.truncate`, `.hidden`.                                                                                                                                                                                                                                                                                                                              |
| `styles/primitives.css` | Imports one file per family from `styles/primitives/`: buttons, panels, badges, inputs, dialogs, logs and the rest of the library.                                                                                                                                                                                                                                                                                                                                                 |
| `styles/page.css`       | `.page` (width via `--page-max`), `.list-table`, `.row-empty`.                                                                                                                                                                                                                                                                                                                                                                                                                     |

`Layout.astro` keeps only the header's styles, which is Layout's own markup.

## Behaviour: component script or lib module

A component that needs JavaScript gets a `lib/` module, never a `<script>`
block of its own. Layout binds once what works by delegation (`bindFolds()`,
`bindLogs()`); a page binds the rest to its element (`bindMenu()`,
`bindDropZone()`, `bindModal()`…). Two examples of why:

**`lib/modal.ts` — `openModal` / `closeModal` / `bindModal`.** A component
script runs once per component instance and owns its element; that fits a
widget that opens itself. These modals never open themselves. `project.astro`
holds 5 of them and the page code already knows when each should appear, what
to prefill, and which field to focus. A script inside `Modal.astro` would have
to expose that back to the page through events or globals, which is more
machinery than `bindModal(overlay)` returning `{ open, close, isOpen }`.

`bindModal` handles outside-click and the `✕`/`[data-modal-close]` buttons.
**It deliberately does not bind Escape.** `lib/keyboard.ts` owns the page-wide
Esc cascade (drawer, then modal, then search box, then selection); a second
listener inside the modal would close two layers on one keypress.

`openModal` defers focus with `requestAnimationFrame` because the overlay is
`display: none` until the class lands, and focusing a hidden input does
nothing.

**Badges are strings, not components.** `lib/badges.ts` writes the same markup
and the same tone classes that `Badge.astro` renders, because almost every
badge in the dashboard is built by a poller. `Badge.astro` takes its tone type
from that module so the two cannot drift.

## Class naming

One convention, applied to everything touched: lowercase, hyphenated,
`block-element` with the block first — `.page-head`, `.page-head-actions`,
`.modal-foot`, `.field-label`, `.search-kbd`. Variants are a modifier class
beside the base, not a compound: `.btn .btn-primary`, `.badge .badge-ok`,
`.modal .modal-plain`. No BEM double underscores, no utility soup, no
`!important`.

## Verifying a change here

Everything below runs from the repo root:

```
npm --prefix web run build
npm --prefix web run typecheck
npm --prefix web run test
make lint-web
cd web && npx prettier --check src
```

For visual regressions, the build's own output is the thing to diff: for each
page in `web/dist`, concatenate the stylesheets it links in link order, flatten
to last-wins declarations per selector (applying layered rules before unlayered
ones), and compare against the same flattening from before the change. Note
that this catches a _changed_ declaration but not a _shadowed_ one: a page
rule that still exists but now loses to a more specific shared selector.

## Loading and leaving a page

Helpers every page uses instead of its own version:

- **`latest()`** (`lib/page.ts`) for a panel that shows one thing at a time (an
  agent, a filter, a task). Each call cancels the request before it; check
  `turn.stale()` after every `await` and before painting. A handler acts on the
  thing that was painted, never on a global that may have moved on.
- **`startPoller({ fetch })`** (`lib/reactive.ts`) for anything on a timer. The
  `fetch` awaits its work and lets errors out, or there is no backoff. A failed
  poll keeps the last data on screen.
- **`paint()`** and **`reconcile()`** (`lib/reactive.ts`) to redraw: equal markup
  is left alone and the focus stays.
- **`guardUnsaved()`** and **`confirmDiscard()`** (`lib/leave-guard.ts`) for a form
  with a Save button; **`bindDraft()`** (`lib/drafts.ts`) for a box people write in
  and send. Drafts never hold secrets.
- **`api.get()`** shares equal reads in flight; **`api.recent()`** reuses a list that
  every page asks for.
- What is unsaved, for `guardUnsaved()`: **`watchForm(host)`** (`lib/form-dirty.ts`)
  for a form filled once; **`heldForm(ids)`** (`lib/held-form.ts`) for one that is
  repainted while someone types; **`savedForm(read)`** (`lib/saved-form.ts`) when
  the values are not plain fields.
- **`onePlace()`** (`lib/one-place.ts`) opens one thing at a time in a panel, with
  its loading and failed states. **`loadState()`** (`lib/load-state.ts`) does the
  failed state of a list, keeping the rows already read.
- A read that fails shows the error and a way to retry. It never opens an empty
  editor, whose Save would replace what is there.

import * as ui from "../src/lib/ui";
import { videoFrameHTML } from "../src/lib/video-viewer";

export interface Example {
  name: string;
  html: string;
  column?: boolean;
}

const noop = { "data-demo": "" };
const button = (label: string, o: object = {}) =>
  ui.buttonHTML({ label, attrs: noop, ...o } as ui.ButtonOptions);
const icon = (name: string, label: string, o: object = {}) =>
  ui.buttonHTML({ iconOnly: true, icon: name, label, attrs: noop, ...o } as ui.ButtonOptions);
const CAPTURE =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="gray"/></svg>',
  );
const each = <T>(items: readonly T[], f: (item: T) => string) => items.map(f).join("");
const row = (name: string, html: string): Example => ({ name, html });
const col = (name: string, html: string): Example => ({ name, html, column: true });
const brand = (label: string, size?: "lg") =>
  `<span class="brand${size ? " brand-lg" : ""}"><svg class="brand-logo" viewBox="0 0 1636 512" role="img" aria-label="${label}"><use href="#i-thulu"></use></svg></span>`;
const people = [
  { value: "ana", label: "Ana Ruiz" },
  { value: "leo", label: "Leo Park" },
  { value: "bot", label: "Reviewer agent", icon: "bot" },
];
const swatches = ["blue", "green", "purple", "red"].map((c) => ({
  value: c,
  label: c,
  color: `var(--tag-${c}-fg)`,
}));

const logDemo = (key: string): ui.LogOptions => {
  const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const skipped = (n: number, hours: number): ui.LogEntry => ({
    key: `s${n}`,
    at: at(hours),
    title: "4 h heartbeat",
    badgeHTML: ui.badgeHTML("Skipped", "neutral", { size: "sm" }),
    detail: "nothing new since the last wake-up",
    same: "skipped",
  });
  const failed = (n: number, hours: number): ui.LogEntry => ({
    key: `f${n}`,
    at: at(hours),
    title: "It asked for it",
    badgeHTML: ui.badgeHTML("Failed", "danger", { size: "sm" }),
    meta: "1 event",
    detail:
      "chat-turn.sh exited 137: the run went over its memory limit (4 GB): node node_modules/.bin/vite --host 127.0.0.1 --port 4713 --strictPort used 445 MB, the whole run 4.6 GB",
    actionsHTML: button("Open chat", { variant: "ghost", size: "sm" }),
  });
  return {
    key,
    label: "Recent wake-ups",
    entries: [
      ...[0, 0.1, 0.2].map((h, i) => skipped(i, h)),
      failed(1, 26),
      failed(2, 27),
      ...Array.from({ length: 14 }, (_, i) => ({
        ...skipped(9 + i, 50 + i * 24),
        same: undefined,
      })),
    ],
  };
};

const logShort = (key: string) => ({
  key,
  label: "Recent wake-ups",
  entries: ["It asked for it", "4 h heartbeat", "A task changed"].map((title, i): ui.LogEntry => ({
    key: String(i),
    at: new Date(Date.now() - i * 3_600_000).toISOString(),
    title,
  })),
});

export const EXAMPLES: Record<string, Example[]> = {
  "action-bar": [
    col(
      "selection",
      ui.actionBarHTML({ label: "3 selected", actionsHTML: button("Move") + button("Delete") }),
    ),
  ],
  avatar: [
    row(
      "kinds",
      each(["person", "agent", "system"] as const, (kind) =>
        ui.avatarHTML({ name: "Ana Ruiz", kind }),
      ),
    ),
    row(
      "sizes",
      each(["xs", "sm", "md"] as const, (size) => ui.avatarHTML({ name: "Ana Ruiz", size })),
    ),
    row(
      "status",
      each(["ok", "warn", "danger", "muted"] as const, (status) =>
        ui.avatarHTML({ name: "Leo Park", status, label: status }),
      ),
    ),
    row(
      "the color of the data",
      each(["#27ae60", "#d76b6b"] as const, (color) =>
        ui.avatarHTML({ name: "dev", kind: "agent", letters: true, shape: "square", color }),
      ),
    ),
    row("author line", ui.authorLineHTML({ name: "Ana Ruiz", kind: "person", avatar: true })),
  ],
  badge: [
    row(
      "tones",
      each(
        ["neutral", "ok", "warn", "danger", "muted", "accent", "primary", "info"] as const,
        (tone) => ui.badgeHTML(tone, tone),
      ),
    ),
    row(
      "shapes",
      ui.badgeHTML("Running", "accent", { shape: "pill", dot: true, pulse: true }) +
        ui.badgeHTML("v2.1", "neutral", { mono: true }) +
        ui.badgeHTML("Draft", "neutral", { edge: "dashed" }),
    ),
    row(
      "dots",
      each(
        ["neutral", "ok", "warn", "danger", "accent", "info", "special", "empty"] as const,
        (t) => ui.dotHTML(t, { label: t }),
      ),
    ),
  ],
  brand: [row("sizes", brand("Thulu") + brand("Thulu", "lg"))],
  button: [
    row(
      "variants",
      each(["default", "primary", "ghost", "danger", "link"] as const, (variant) =>
        button(variant, { variant }),
      ),
    ),
    row(
      "sizes",
      each(["sm", "default", "md"] as const, (size) => button(size, { size })),
    ),
    row(
      "with icon, shortcut, disabled",
      button("New task", { icon: "plus", variant: "primary" }) +
        button("Search", { icon: "search", kbd: "K" }) +
        button("Disabled", { disabled: true }),
    ),
    row(
      "icon only",
      each(["xs", "sm", "default", "lg"] as const, (size) =>
        icon("edit", `Edit ${size}`, { size }),
      ),
    ),
    col(
      "opens a panel under it",
      each(["false", "true"] as const, (open) =>
        button("Files (11)", { icon: "file", drop: true, attrs: { "aria-expanded": open } }),
      ),
    ),
    row(
      "a glyph in the color of the data",
      icon("", "Icon of Bug", { glyph: { icon: "tt-bug", color: "#d76b6b" }, size: "lg" }) +
        icon("", "Color of Bug", { glyph: { color: "#d76b6b" }, size: "lg" }),
    ),
  ],
  "browser-frame": [
    col(
      "an agent moves the page, and asks which button it means",
      ui
        .browserFrameHTML({
          label: "The page",
          src: CAPTURE,
          url: "https://shop.example.com/cart",
          hand: "agent",
        })
        .replace(
          `<div class="browser-picks"></div>`,
          `<div class="browser-picks">${ui.browserPicksHTML(
            [
              { label: "Option 1: Add to cart", box: { x: 40, y: 60, width: 120, height: 30 } },
              { label: "Option 2: Add to list", box: { x: 200, y: 60, width: 120, height: 30 } },
            ],
            { width: 400, height: 250 },
          )}</div>`,
        ),
    ),
    col(
      "no page yet",
      ui.browserFrameHTML({ label: "The page", message: "Opening the agent's browser" }),
    ),
  ],
  callout: [
    col(
      "tones",
      each(["info", "accent", "warn", "danger", "ok", "special"] as const, (tone) =>
        ui.calloutHTML({ tone, title: tone, body: "What happened and what to do next." }),
      ),
    ),
    col(
      "with actions",
      ui.calloutHTML({
        tone: "warn",
        icon: "alert",
        title: "The key expires in 3 days",
        actionsHTML: button("Renew", { size: "sm" }),
      }),
    ),
    col(
      "large, for the result that opens a page",
      ui.calloutHTML({
        size: "lg",
        tone: "ok",
        level: 2,
        title: "Passed today 03:00",
        markHTML: ui.outcomeMarkHTML({ tone: "ok", icon: "check" }),
        metaHTML: ui.metaLineHTML(["Staging", "Nightly", "48 s"]),
        body: "Every check of the case went as expected.",
        actionsHTML: button("Run again", { size: "sm" }),
      }),
    ),
    col(
      "large and wide, for a body with media",
      ui.calloutHTML({
        size: "lg",
        wide: true,
        tone: "ok",
        title: "Passed",
        markHTML: ui.outcomeMarkHTML({ tone: "ok", icon: "check", size: "lg" }),
        bodyHTML: `<div class="thumb-list">${ui.thumbHTML({ src: CAPTURE, label: "Capture 1", attrs: noop })}</div>`,
      }),
    ),
    col(
      "with the form an action opened",
      ui.calloutHTML({
        tone: "warn",
        icon: "flag",
        title: "Needs you",
        body: "2 cases could not run.",
        actionsHTML: button("Skip cases", { size: "sm", attrs: { "aria-expanded": "true" } }),
        formHTML: ui.fieldHTML({
          label: "Reason",
          for: "g-callout-reason",
          control: ui.textareaHTML({ attrs: { id: "g-callout-reason", rows: "2" } }),
        }),
      }),
    ),
  ],
  card: [
    col(
      "default, dashed, off",
      ui.cardHTML({ title: "Billing API", bodyHTML: "12 open tasks" }) +
        ui.cardHTML({ title: "Add a project", bodyHTML: "From a repository", dashed: true }) +
        ui.cardHTML({ title: "Approve the plan", bodyHTML: "Waits for you", waiting: true }) +
        ui.cardHTML({ title: "Archived", bodyHTML: "Read only", off: true }),
    ),
  ],
  catalog: [
    col(
      "items",
      ui.catalogItemHTML({ name: "Reviewer", description: "Reads each change", current: true }) +
        ui.catalogItemHTML({ name: "Planner", description: "Splits a goal into tasks" }),
    ),
    col(
      "entity head",
      ui.entityHeadHTML({
        title: "Reviewer",
        meta: "Edited by Ana",
        badgesHTML: ui.badgeHTML("On", "ok"),
      }),
    ),
    col(
      "file row",
      ui.fileRowHTML({ label: "notes.md", labelMono: true, status: "Saved", tone: "ok" }),
    ),
    col(
      "flush, for a dialog",
      ui.catalogLayoutHTML({
        flush: true,
        navHTML: ui.noteHTML({ text: "Kinds" }),
        listHTML: ui.catalogItemHTML({ name: "developer", description: "Writes the code" }),
        mainHTML:
          ui.entityHeadHTML({ title: "developer", level: 3 }) +
          ui.catalogPaneHTML({ html: ui.noteHTML({ text: "What it brings" }) }) +
          ui.catalogPaneHTML({ kind: "foot", html: button("Install", { variant: "primary" }) }),
      }),
    ),
    col(
      "band and pane",
      ui.catalogPaneHTML({ kind: "band", html: ui.noteHTML({ text: "Saved 2 minutes ago" }) }) +
        ui.catalogPaneHTML({
          html:
            ui.noteHTML({ text: "What the item is made of" }) + ui.noteHTML({ text: "And more" }),
        }),
    ),
    col(
      "save foot",
      ui.saveFootHTML({ dirty: true, actionsHTML: button("Save", { variant: "primary" }) }),
    ),
    row("save state", ui.saveStateHTML(true) + ui.saveStateHTML(false)),
    col(
      "file editor",
      ui.mdEditorHTML({
        path: "agents/reviewer.md",
        pathId: "g-md-path",
        textId: "g-md-text",
        value: "# Reviewer\n\nReads each change.",
        save: { id: "g-md-save" },
        box: true,
      }),
    ),
  ],
  chart: [
    col(
      "bars",
      ui.chartHTML({
        label: "Runs per day",
        bodyHTML: ui.barChart(
          ["Mon", "Tue", "Wed", "Thu"].map((label, i) => ({
            label,
            title: label,
            parts: [
              { value: 4 + i * 2, color: "var(--viz-1)" },
              { value: 3, color: "var(--viz-2)" },
            ],
          })),
          { width: 480, height: 180 },
        ),
      }) +
        ui.chartLegendHTML([
          { label: "Done", color: "var(--viz-1)", swatch: "square" },
          { label: "Failed", color: "var(--viz-2)", swatch: "square" },
        ]),
    ),
    col(
      "shares",
      ui.chartBarsHTML([
        { label: "Planner", share: 62, value: "62%" },
        { label: "Reviewer", share: 38, value: "38%", tone: "viz-2" },
      ]),
    ),
    row("sparkline", `<span class="g-spark">${ui.sparklineSVG([2, 5, 3, 8, 6, 9])}</span>`),
    col(
      "panels side by side",
      ui.chartPanelsHTML(
        ["CPU", "Memory"].map((title) =>
          ui.panelHTML({
            title,
            bodyHTML: ui.chartHTML({ bodyHTML: ui.chartEmptyHTML("No data yet") }),
          }),
        ),
      ),
    ),
  ],
  check: [
    col(
      "checkboxes",
      ui.checkGroupHTML({
        label: "Permissions",
        items: [
          { label: "Read tasks", checked: true, hint: "Titles, comments and files" },
          { label: "Write tasks" },
          { label: "Delete tasks", disabled: true, reason: "Only an owner can" },
        ],
      }),
    ),
    col(
      "radio cards",
      ui.checkGroupHTML({
        type: "radio",
        name: "g-mode",
        label: "Mode",
        layout: "grid",
        items: [
          { label: "Fast", value: "fast", card: true, checked: true, hint: "One pass" },
          { label: "Careful", value: "careful", card: true, hint: "With a review" },
        ],
      }),
    ),
    row(
      "a bare box: its name is only read aloud",
      ui.checkHTML({ label: "Pick SHOP-1", hideLabel: true, checked: true }),
    ),
  ],
  code: [
    col("one line", ui.codeBlockHTML({ text: "npm run ui:check", copy: true })),
    col(
      "several lines",
      ui.codeBlockHTML({ text: "one\ntwo\nthree", multiline: true, copy: true }),
    ),
    col("error", ui.codeBlockHTML({ text: "exit status 1", tone: "danger" })),
  ],
  column: [
    col(
      "a strip of columns",
      `<div class="${ui.columnsClasses()}">${
        ui.columnHTML({
          label: "Build",
          color: "#5fa8d3",
          count: 2,
          fold: true,
          canEdit: true,
          resize: { label: "Resize the column" },
          bodyHTML: ui.noteHTML({ text: "Cards go here" }),
        }) +
        ui.columnHTML({ label: "Review", color: "#c58af9", count: 0, flags: ["over"] }) +
        ui.columnHTML({ label: "Done", color: "#7ac77a", count: 4, canEdit: true, editing: true })
      }<div class="${ui.columnClasses(["ghost"])}">${button("Add column", { icon: "plus", variant: "ghost" })}</div></div>`,
    ),
    col(
      "a grid of columns",
      `<div class="${ui.columnsClasses("grid")}">${each(["Plan", "Build", "Ship"], (label) =>
        ui.columnHTML({
          label,
          color: "#5fa8d3",
          canEdit: true,
          editing: true,
          bodyHTML: ui.noteHTML({ text: "What the column does" }),
        }),
      )}</div>`,
    ),
  ],
  comment: [
    col(
      "a comment that waits, with its replies and who is typing",
      ui.commentHTML({
        boxed: true,
        waiting: true,
        label: "Thread of dev",
        author: "dev",
        avatarHTML: ui.avatarHTML({ name: "dev", kind: "agent" }),
        tagsHTML: ui.tagHTML("Waits for you", { size: "sm", tone: "warn", icon: "stop" }),
        where: "in Review",
        time: { iso: "2026-10-01T10:00:00Z", text: "10:00" },
        bodyHTML: ui.mdHTML('<p>Which cache? <span class="mention">@ops</span> knows.</p>', {
          compact: true,
        }),
        repliesHTML:
          ui.commentHTML({
            author: "Ana",
            avatarHTML: ui.avatarHTML({ name: "Ana", kind: "person" }),
            time: { iso: "2026-10-01T10:05:00Z", text: "10:05" },
            bodyHTML: "Redis.",
          }) +
          ui.commentNoteHTML({ icon: "clock", html: "The run paused after 200 turns" }) +
          ui.typingHTML({
            avatarHTML: ui.avatarHTML({ name: "dev", kind: "agent", size: "sm" }),
            html: "<strong>dev</strong> is replying…",
          }),
      }),
    ),
    col(
      "a long comment, clipped",
      ui.commentHTML({
        boxed: true,
        label: "Thread of Ana",
        author: "Ana",
        clipped: true,
        bodyHTML: "<p>One line of the report.</p>".repeat(9),
      }),
    ),
  ],
  confirm: [
    row(
      "opens over the page",
      button("Delete project", { variant: "danger", attrs: { "data-open": "confirm" } }),
    ),
  ],
  control: [
    col(
      "input",
      ui.inputHTML({ attrs: { placeholder: "Name", "aria-label": "Name" } }) +
        ui.inputHTML({ mono: true, attrs: { value: "sk-example", "aria-label": "Key" } }) +
        ui.inputHTML({ attrs: { value: "Disabled", disabled: true, "aria-label": "Disabled" } }),
    ),
    row(
      "select",
      ui.selectHTML({ options: people, attrs: { "aria-label": "Person" } }) +
        ui.selectHTML({ options: people, size: "sm", attrs: { "aria-label": "Person, small" } }) +
        ui.selectHTML({
          options: [
            { group: "Engine defaults", options: [{ value: "a", label: "Claude Code" }] },
            { group: "Profiles", options: [{ value: "b", label: "Night runs" }] },
          ],
          value: "b",
          attrs: { "aria-label": "Profile, in groups" },
        }),
    ),
    col(
      "textarea",
      ui.textareaHTML({ value: "Two\nlines", attrs: { rows: 3, "aria-label": "Notes" } }),
    ),
    col(
      "code editor",
      ui.textareaHTML({
        code: true,
        value: "steps:\n  - run: npm test",
        attrs: { rows: 4, "aria-label": "Recipe" },
      }),
    ),
    col(
      "title edited in place",
      ui.inputHTML({ look: "title", attrs: { value: "Nightly report", "aria-label": "Name" } }),
    ),
  ],
  conversation: [
    col(
      "messages",
      ui.messageHTML({ role: "user", author: "Ana Ruiz", text: "Can you check the build?" }) +
        ui.messageHTML({
          role: "agent",
          author: "Reviewer",
          text: "It passes. Two warnings left.",
        }) +
        ui.messageHTML({
          role: "agent",
          author: "Reviewer",
          text: "The run stopped.",
          tone: "error",
        }),
    ),
    col(
      "composer",
      ui.composerHTML({ label: "Comment", placeholder: "Write a comment", attach: true }),
    ),
  ],
  cost: [
    row(
      "estimate and no price",
      `<span class="est">$0.42</span><span class="unpriced">no price</span>`,
    ),
  ],
  count: [
    row(
      "tones",
      each(["neutral", "accent", "warn", "danger"] as const, (tone) =>
        ui.countHTML(7, { tone, pill: true }),
      ) + ui.countHTML(120, { max: 99, pill: true }),
    ),
  ],
  delta: [
    row(
      "sizes, one side only, with the share of each",
      each(["xs", "sm", "md"] as const, (size) =>
        ui.deltaHTML({ added: "+128", deleted: "−14", size }),
      ) +
        ui.deltaHTML({ added: "+9" }) +
        ui.deltaHTML({
          added: "+128",
          deleted: "−14",
          size: "md",
          boxes: ["added", "added", "added", "deleted", "none"],
        }),
    ),
  ],
  "file-card": [
    col(
      "open, folded and read",
      ui.fileCardHTML({
        path: "web/src/lib/diff/view.ts",
        open: true,
        toggle: { label: "Show or hide the file" },
        tagsHTML: ui.deltaHTML({ added: "+12", deleted: "−3" }),
        asideHTML: ui.checkHTML({ label: "Seen" }),
        note: "This file is locked",
        noteTone: "warn",
        bodyHTML:
          ui.codeBlockHTML({ text: "+ const files = [];", multiline: true }) +
          ui.fileCardStripHTML({ text: "Only the first 500 lines", tone: "warn", icon: "warn" }),
      }) +
        ui.fileCardHTML({
          path: "web/package-lock.json",
          done: true,
          toggle: { label: "Show or hide the file" },
          tagsHTML: ui.deltaHTML({ added: "+2,310", deleted: "−1,904" }),
          note: "Generated file",
          noteActionHTML: button("Show it", { variant: "link" }),
        }),
    ),
    col("loading", ui.fileCardSkeletonHTML()),
  ],
  "file-tree": [
    col(
      "folders, a locked file, one deleted, the one on screen",
      ui.fileTreeHTML([
        { name: "web/src", open: true, added: "+20" },
        { name: "view.ts", depth: 1, change: "M", mark: "lock", current: true },
        { name: "delta.ts", depth: 1, change: "A" },
        { name: "old.ts", depth: 1, change: "D", done: true },
        { name: "docs", open: false },
      ]) +
        ui.fileLegendHTML([
          { change: "A", label: "Added" },
          { change: "M", label: "Modified" },
          { change: "D", label: "Deleted" },
          { mark: "lock", label: "Locked" },
        ]),
    ),
    col("over the page", ui.fileTreeHTML([{ name: "view.ts", change: "M" }], { pop: true })),
  ],
  disclosure: [
    col(
      "variants",
      each(["help", "code", "fields", "row"] as const, (variant) =>
        ui.disclosureHTML({ variant, summary: variant, body: "What opens underneath." }),
      ),
    ),
    col(
      "rows of a list, with a count at the end and a padded body",
      `<div class="row-list">${each(["Goal", "Acceptance criteria"] as const, (title) =>
        ui.disclosureHTML({
          variant: "row",
          inset: true,
          open: title === "Goal",
          summaryHTML: `<span class="disclosure-title">${title}</span>`,
          meta: "3 lines",
          body: "What opens underneath.",
        }),
      )}</div>`,
    ),
    col(
      "a line inside another box",
      ui.calloutHTML({
        tone: "warn",
        icon: "alert",
        title: "@helper asks for confirmation",
        bodyHTML: ui.disclosureHTML({
          variant: "line",
          summaryHTML: '<span class="disclosure-title">Delete the task "Export invoices"</span>',
          body: "DELETE /tasks/a1b2c3d4",
        }),
      }),
    ),
  ],
  flash: [
    col(
      "what a link just revealed",
      `<div class="flash">${ui.panelHTML({ title: "Round 3", bodyHTML: "<p>The build failed.</p>" })}</div>`,
    ),
  ],
  fold: [
    col(
      "a list of them",
      ui.foldListHTML([
        {
          key: "g-1",
          title: "Claude Code",
          meta: "6 agents run with it",
          state: "Ready",
          actionsHTML: button("Update", { size: "sm" }),
          bodyHTML:
            ui.foldSectionHTML({
              title: "Version",
              bodyHTML: ui.listRowHTML({ flush: true, title: "2.1.4 on this computer" }),
            }) +
            ui.foldSectionHTML({
              title: "Profiles",
              bodyHTML: ui.listRowHTML({ flush: true, title: "Work account" }),
            }),
        },
        {
          key: "g-2",
          title: "Codex",
          state: "Not set up",
          tone: "muted",
          bodyHTML: ui.foldSectionHTML({ bodyHTML: "Add a key." }),
        },
        {
          key: "g-3",
          title: "OpenCode",
          meta: "2 agents wait for it",
          state: "The key stopped working",
          tone: "danger",
          bodyHTML: "Replace the key.",
        },
      ]),
    ),
  ],
  gate: [
    row(
      "one card in the middle of the page",
      '<div class="gate-card"><svg class="gate-tentacle" viewBox="0 0 125 163" aria-hidden="true">' +
        '<use href="#i-tentacle"></use></svg>' +
        ui.pageHeadHTML({ title: "Sign in", subtitle: "Use your company account" }) +
        button("Continue", { size: "md" }) +
        "</div>",
    ),
  ],
  log: [
    col("days, repeats, long errors", ui.logHTML(logDemo("g-log"))),
    col(
      "under a title that closes it",
      ui.logHTML({ ...logDemo("g-log-2"), title: "Recent wake-ups" }),
    ),
    col(
      "loading more",
      ui.logHTML(logShort("g-log-busy")) + ui.logFootHTML({ server: true, busy: true }),
    ),
    col(
      "could not load more",
      ui.logHTML(logShort("g-log-failed")) + ui.logFootHTML({ server: true, failed: true }),
    ),
    col("the server sends no more than these", ui.logHTML({ ...logShort("g-log-cut"), cut: 3 })),
    col(
      "empty",
      ui.logHTML({
        ...logShort("g-log-empty"),
        entries: [],
        emptyHTML: ui.emptyStateHTML({ size: "sm", title: "No wake-ups yet" }),
      }),
    ),
  ],
  drawer: [
    row("opens at the side", button("Open drawer", { attrs: { "data-open": "drawer" } })),
    col(
      "a title that acts",
      ui.drawerHeadHTML({
        title: "Fix the login",
        titleId: "g-drawer-act",
        titleAction: true,
        closable: false,
      }),
    ),
    col(
      "a title edited in place, and empty",
      ui.drawerHeadHTML({
        title: "Checkout with a coupon",
        titleId: "g-drawer-edit",
        titlePlaceholder: "Untitled",
      }) +
        ui.drawerHeadHTML({
          title: "",
          titleId: "g-drawer-edit-empty",
          titlePlaceholder: "Untitled",
        }),
    ),
    col(
      "the head folded to one line",
      `<div class="drawer-compact">${ui.drawerHeadHTML({
        title: "Checkout with a coupon that expired before the order was placed",
        titleId: "g-drawer-compact",
        eyebrowHTML: "SHOP-7",
      })}</div>`,
    ),
  ],
  dropzone: [
    col(
      "folder or zip",
      ui.dropZoneHTML({ id: "g-drop", title: "Drop a folder", sub: "Or a .zip" }),
    ),
    col(
      "what will be sent",
      ui.uploadPlanHTML({
        files: [],
        count: 42,
        bytes: 310_000,
        history: 12,
        excluded: ["node_modules/"],
        skipped: ["video.mov"],
      }),
    ),
    col(
      "what arrived",
      ui.uploadReportHTML({
        files: 42,
        bytes: 310_000,
        excluded: ["node_modules/"],
        excluded_count: 1,
        skipped_count: 0,
        history: true,
        branch: "main",
        commit: "a1b2c3d",
        changed: true,
      }),
    ),
  ],
  empty: [
    col(
      "with an action",
      ui.emptyStateHTML({
        icon: "folder",
        title: "No projects yet",
        body: "A project ties a repository to its tasks.",
        action: { label: "Add project", variant: "primary", attrs: noop },
      }),
    ),
    col("small", ui.emptyStateHTML({ size: "sm", title: "Nothing here" })),
    col("failed", ui.emptyStateHTML({ tone: "danger", title: "Could not load", size: "sm" })),
  ],
  facts: [
    col(
      "layouts",
      each(["columns", "inline", "grid", "stacked"] as const, (layout) =>
        ui.factsHTML(
          [
            { label: "Branch", value: "main", mono: true },
            { label: "Owner", value: "Ana Ruiz" },
          ],
          { layout },
        ),
      ),
    ),
  ],
  form: [
    col(
      "fields",
      ui.fieldHTML({
        label: "Repository",
        for: "g-repo",
        help: "HTTPS or SSH.",
        control: ui.inputHTML({ attrs: { id: "g-repo" } }),
      }) +
        ui.fieldHTML({
          label: "Name",
          for: "g-name",
          optional: true,
          error: "That name is taken.",
          control: ui.inputHTML({ attrs: { id: "g-name", value: "api", "aria-invalid": "true" } }),
        }),
    ),
    col(
      "section",
      ui.formSectionHTML({
        legend: "Schedule",
        ruled: true,
        bodyHTML: ui.fieldHTML({
          label: "Hour",
          for: "g-hour",
          control: ui.inputHTML({ attrs: { id: "g-hour", value: "9:00" } }),
        }),
      }),
    ),
    col("form error", ui.formErrorHTML({ text: "The server refused the change." })),
    row(
      "status",
      ui.inlineStatusHTML({ text: "Saved", tone: "ok" }) +
        ui.inlineStatusHTML({ text: "Failed", tone: "danger" }),
    ),
    col(
      "a title that grows with its text",
      ui.textareaHTML({
        look: "title",
        grow: true,
        value: "Two shirts add up in the cart",
        attrs: { rows: 1, "aria-label": "Title" },
      }),
    ),
    col("date", ui.dateInputHTML({ id: "g-date", mode: "date", value: "2030-05-01" })),
  ],
  console: [
    row(
      "the output of a run, event by event",
      ui.consoleHTML({
        label: "Output of the run",
        maxHeight: "sm",
        html:
          ui.consoleEventHTML({ head: "system · init · model sonnet" }) +
          ui.consoleEventHTML({ head: "user", text: "Fix the login.", tone: "accent" }) +
          ui.consoleEventHTML({ head: "assistant", text: "Reading login.ts", tone: "special" }) +
          ui.consoleEventHTML({ head: "tool_use", text: "[tool_use: Bash]", tone: "warn" }) +
          ui.consoleEventHTML({ head: "result · turns 3 · $0.1234", tone: "ok" }),
      }),
    ),
    row(
      "plain lines",
      ui.consoleHTML({ label: "Raw output", text: "PASS login.test.ts\n3 passed" }),
    ),
  ],
  glyph: [
    row(
      "a type, a priority and a type without an icon",
      ui.glyphHTML({ icon: "tt-bug", color: "#d76b6b", label: "Bug" }) +
        ui.glyphHTML({ icon: "alert", tone: "danger", label: "Urgent" }) +
        ui.glyphHTML({ icon: "arrow-up", tone: "warn", label: "High" }) +
        ui.glyphHTML({ color: "#5fa8d3", label: "Chore" }),
    ),
    row(
      "states of a step: done, under way, waiting, failed",
      ui.glyphHTML({ icon: "check-circle", tone: "ok", label: "Done" }) +
        ui.glyphHTML({ live: true, tone: "info", label: "Running" }) +
        ui.glyphHTML({ icon: "lock", tone: "warn", label: "Blocked" }) +
        ui.glyphHTML({ icon: "x-circle", tone: "danger", label: "Failed" }),
    ),
  ],
  history: [
    col(
      "versions",
      `<ul class="rev-list">${ui.historyRowsHTML([
        { action: "Edited the prompt", meta: "Ana, 2 h ago", current: true },
        { action: "Created", meta: "Leo, yesterday" },
      ])}</ul>`,
    ),
    col("list and preview", ui.historyViewHTML({ title: "Versions", pick: "Pick a version" })),
    col(
      "one version",
      ui.historyPreviewHTML({
        when: "Ana, 2 h ago",
        body: { text: "Reads each change." },
        facts: ["Model changed"],
        files: [{ path: "notes.md", text: "one\ntwo" }],
        action: { label: "Restore" },
      }),
    ),
  ],
  kbd: [
    row("keys", ui.kbdHTML("K") + ui.kbdHTML(["Shift", "P"]) + ui.kbdHTML("Esc", { size: "sm" })),
  ],
  "list-row": [
    col(
      "the edge says how the thing inside is doing",
      each(["ok", "warn", "danger"] as const, (edge) =>
        ui.rowGroupBoxedHTML(ui.listRowHTML({ title: "acme/shop", meta: "#12" }), { edge }),
      ),
    ),
    col(
      "boxed rows that open",
      ui.rowGroupBoxedHTML(
        ui.listRowHTML({
          as: "button",
          title: "Claude",
          meta: "2 profiles",
          expanded: false,
          leadHTML: ui.dotHTML("ok", { label: "Working" }),
        }) +
          ui.listRowHTML({
            as: "button",
            title: "Codex",
            meta: "No credentials",
            expanded: false,
            leadHTML: ui.dotHTML("empty", { label: "Not set up" }),
          }),
      ),
    ),
    col(
      "plain rows",
      ui.listRowsHTML([
        { title: "Fix the login", aside: "2 h", badgesHTML: ui.badgeHTML("Review", "accent") },
        { title: "Update the docs", aside: "1 d", dim: true },
      ]),
    ),
    col(
      "an unsaved edit adds one and takes one out",
      ui.rowGroupBoxedHTML(
        ui.listRowHTML({
          title: "Pay with a saved card",
          change: "added",
          asideHTML: ui.badgeHTML("New", "warn"),
        }) + ui.listRowHTML({ title: "Pay in cash", change: "removed" }),
      ),
    ),
    col(
      "a lead and an aside whose parts are cells of the row's own grid",
      ui.listRowHTML({
        title: "Pay with a saved card",
        leadHTML:
          ui.outcomeMarkHTML({ tone: "ok", icon: "check", label: "Passed" }) +
          ui.metaLineHTML(["SHOP-1"]),
        asideHTML: ui.tagHTML("staging", { size: "sm" }) + ui.tagHTML("prod", { size: "sm" }),
        cells: true,
      }),
    ),
    col(
      "rows that open on a click and are put in order by hand",
      ui.listRowsHTML([
        {
          opens: true,
          title: "Write the migration",
          leadHTML:
            ui.rowGripHTML({ title: "Drag" }) + ui.glyphHTML({ icon: "check-circle", tone: "ok" }),
        },
        {
          opens: true,
          title: "Read the new column",
          leadHTML: ui.rowGripHTML({ title: "Drag" }) + ui.glyphHTML({ live: true }),
          attrs: { "data-drag": "after" },
        },
      ]),
    ),
    col(
      "flush rows, for a section that already has its padding",
      ui.listRowsHTML([
        { flush: true, title: "Work account", titleAction: true, meta: "opus, key …x7Qa" },
        { flush: true, title: "2.1.357 on this computer", aside: "Up to date" },
      ]),
    ),
    col(
      "lines of a log",
      ui.rowGroupBoxedHTML(
        ui.listRowHTML({ size: "xs", inline: true, title: "Bash", meta: "make", aside: "12 s" }) +
          ui.listRowHTML({ size: "xs", inline: true, title: "Read", meta: "main.go" }),
      ),
    ),
    col(
      "rows to pick",
      ui.rowGroupBoxedHTML(
        each(["Sign in", "Add to the cart"], (title) =>
          ui.rowCheckHTML(
            ui.checkHTML({
              label: `Pick ${title}`,
              hideLabel: true,
              checked: title === "Sign in",
            }),
            ui.listRowHTML({ href: "#", title }),
          ),
        ),
        { cls: "row-list" },
      ),
    ),
    col("group head", ui.groupHeadHTML({ title: "In progress", meta: "4 tasks", icon: "folder" })),
    col(
      "group head that folds",
      ui.groupHeadHTML({ as: "button", title: "Build", meta: "3", expanded: true, attrs: noop }) +
        ui.groupHeadHTML({ as: "button", title: "Review", meta: "2", attrs: noop }) +
        ui.groupHeadHTML({
          as: "button",
          band: true,
          dot: "#22aa55",
          title: "Done",
          meta: "4",
          attrs: noop,
        }),
    ),
  ],
  mascot: [
    row(
      "awake, asleep and as a button",
      ui.mascotHTML() +
        ui.mascotHTML({ shut: true }) +
        ui
          .mascotButtonHTML({ label: "Who tests", attrs: noop })
          .replace(
            `<span class="mascot-helper" hidden></span>`,
            `<span class="mascot-helper" data-state="working">${ui.icoSvg("zap", { size: "sm" })}</span>`,
          ),
    ),
  ],
  menu: [
    row(
      "entries",
      ui.menuHTML(
        [
          { head: "Task" },
          { title: "Edit", icon: "edit", kbd: "E" },
          { title: "Duplicate", icon: "copy", disabled: true },
          { sep: true },
          { title: "Delete", icon: "trash", danger: true },
        ],
        { label: "Task actions", open: true },
      ),
    ),
  ],
  meta: [
    col(
      "parts with a dot between them",
      ui.metaLineHTML([
        { text: "EV-4", mono: true },
        "Staging",
        { text: "SHOP-1", href: "#" },
        { html: "runs on <b>Production</b>" },
      ]),
    ),
    col(
      "one line: only the first part is cut",
      ui.metaLineHTML(["A very long title that gives way to what follows it", "Review"], {
        oneLine: true,
      }),
    ),
  ],
  modal: [
    row(
      "sizes",
      each(["sm", "md", "lg"] as const, (size) =>
        button(size, { attrs: { "data-open": `modal-${size}` } }),
      ),
    ),
    row("led by a search field", button("Search", { attrs: { "data-open": "modal-search" } })),
  ],
  note: [
    col(
      "sizes and looks",
      ui.noteHTML({
        html: 'Runs pull it before each step. <a href="#note">See the last pull</a>',
      }) +
        ui.noteHTML({ size: "xs", text: "Default 30 minutes" }) +
        ui.noteHTML({ mono: true, text: "sha256:9f2c" }) +
        ui.noteHTML({ strong: true, text: "Columns in use" }) +
        ui.noteHTML({
          size: "xs",
          links: "inherit",
          html: 'Thulu 1.4.0 <a href="#note">Terms</a>',
        }),
    ),
    col(
      "tones",
      each(["quiet", "neutral", "ok", "warn", "danger"] as const, (tone) =>
        ui.noteHTML({ tone, text: `A ${tone} note` }),
      ),
    ),
  ],
  outcome: [
    row(
      "marks",
      ui.outcomeMarkHTML({ tone: "ok", icon: "check", label: "Passes" }) +
        ui.outcomeMarkHTML({ tone: "danger", icon: "x", label: "Fails" }) +
        ui.outcomeMarkHTML({ tone: "warn", glyph: "~", label: "Flaky" }) +
        ui.outcomeMarkHTML({ tone: "muted", icon: "minus", label: "No runs" }) +
        ui.outcomeMarkHTML({ tone: "ok", icon: "check", size: "lg", label: "Passes" }),
    ),
    ...(["xs", "sm", "md"] as const).map((size) =>
      row(
        `strip ${size}`,
        ui.outcomeStripHTML(
          (["ok", "ok", "danger", "warn", "muted"] as const).map((tone) => ({ tone })),
          { label: "Last 5 runs", size },
        ),
      ),
    ),
    row(
      "a strip to choose a run from",
      ui.outcomePickHTML(
        [
          { tone: "ok", label: "Monday 03:00" },
          { tone: "danger", label: "Tuesday 03:00", selected: true },
          { tone: "ok", label: "Wednesday 03:00" },
        ],
        { label: "Latest runs" },
      ),
    ),
  ],
  "page-head": [
    col(
      "a title renamed in place",
      ui.pageHeadHTML({
        title: "Main board",
        titleEdit: { placeholder: "Tasks", hint: "Click to rename" },
        subHTML: "<strong>11</strong> open, <strong>3</strong> in progress",
      }),
    ),
    col(
      "page",
      ui.pageHeadHTML({
        title: "Projects",
        subtitle: "Repositories and their tasks",
        crumbs: [{ label: "Home", href: "#" }, { label: "Projects" }],
        actionsHTML: button("New", { variant: "primary", icon: "plus" }),
      }),
    ),
    col(
      "section",
      ui.pageHeadHTML({ level: "section", title: "Members", subtitle: "Who can enter" }),
    ),
    col(
      "a section on one line at any width",
      ui.pageHeadHTML({
        level: "section",
        line: true,
        title: "Checkout",
        subtitle: "4 cases",
        actionsHTML: button("More", { size: "sm" }),
      }),
    ),
    col(
      "a bar: back, title and status in one row",
      ui.pageHeadHTML({
        bar: true,
        title: "Two shirts add up",
        back: { label: "Tests", attrs: noop },
        statusHTML: ui.noteHTML({ tag: "span", text: "Staging" }),
        actionsHTML: button("Script", { variant: "ghost", icon: "list" }),
      }),
    ),
    col(
      "a hero",
      ui.pageHeadHTML({ hero: true, title: "What do we test?", subtitle: "From TC-1 of SHOP-1" }),
    ),
  ],
  panel: [
    col(
      "tones",
      ui.panelHTML({
        title: "Environment",
        aside: "3 values",
        body: "Shared by every run.",
        actionsHTML: button("Edit", { size: "sm" }),
      }) + ui.panelHTML({ title: "Danger zone", tone: "danger", body: "This cannot be undone." }),
    ),
    col(
      "a form ruled off from the list under it",
      `<div class="${ui.panelClasses()}"><div class="${ui.panelBodyClasses({ ruled: true })}">${ui.inputHTML(
        { attrs: { "aria-label": "Email", value: "ana@example.com" } },
      )}</div><div class="${ui.panelBodyClasses()}">${ui.noteHTML({ text: "Two people" })}</div></div>`,
    ),
    col(
      "sticky foot",
      ui.panelHTML({
        title: "Checkout",
        body: "The actions stay in view while a long body scrolls.",
        footSticky: true,
        footHTML: button("Approve", { size: "sm" }),
      }),
    ),
    col("raised, over the page", ui.panelHTML({ raised: true, body: "Who makes the clicks." })),
    col("section head", ui.sectionHeadHTML({ title: "Files", count: 3 })),
  ],
  "pane-bar": [
    col(
      "at the top and at the bottom",
      ui.paneBarHTML({
        title: "11 files",
        html: ui.deltaHTML({ added: "+128", deleted: "−14" }),
        endHTML: button("Fold all", { size: "sm" }),
      }) +
        ui.paneBarHTML({
          edge: "bottom",
          label: "Waiting for approval",
          leadHTML: ui.badgeHTML("Waiting", "warn", { shape: "pill" }),
          title: "Push",
          text: "The branch is ready to push",
          endHTML: button("Approve", { variant: "primary" }),
        }),
    ),
  ],
  "path-chart": [
    col(
      "a path with a skip and a return",
      ui.panelHTML({
        flush: true,
        bodyHTML: ui.pathChartHTML({
          label: "The path of the task",
          width: 640,
          height: 190,
          nodes: [
            { x: 60, lines: ["Plan"], title: "Plan", color: "#56ccf2", value: "1" },
            {
              x: 230,
              lines: ["Build"],
              title: "Build",
              color: "#f2994a",
              value: "2",
              state: "now",
              badges: [{ icon: "help", tone: "special", text: "2", x: 215, w: 31 }],
            },
            { x: 400, lines: ["Review"], title: "Review", color: "#27ae60", value: "1" },
            { x: 570, lines: ["Ship"], title: "Ship" },
          ],
          links: [
            { from: 60, to: 230, title: "Plan to Build" },
            { from: 60, to: 400, title: "Plan to Review", depth: 18, label: "skipped" },
            {
              from: 400,
              to: 230,
              title: "Review sent it back",
              tone: "warn",
              depth: 35,
              label: "R2",
              labelWidth: 46,
            },
          ],
        }),
        footHTML: ui.pathLegendHTML([
          { node: "2", label: "times in that stage" },
          { link: "warn", label: "sent back" },
          { icon: "help", tone: "special", label: "questions" },
        ]),
      }),
    ),
  ],
  picker: [
    row(
      "one and several",
      ui.pickerHTML({
        id: "g-one",
        label: "Assign",
        items: people,
        search: "Search",
        place: "inline",
      }) +
        ui.pickerHTML({
          id: "g-many",
          label: "Reviewers",
          multi: true,
          items: people.map((p, i) => ({ ...p, selected: i === 0 })),
          place: "inline",
        }) +
        ui.pickerHTML({
          id: "g-rich",
          label: "Agents",
          items: [
            {
              value: "dev",
              label: "Developer",
              sub: "Writes the code and opens the pull request",
              tags: ["GitHub", "Browser"],
              leadHTML: ui.avatarHTML({ kind: "agent", name: "dev", letters: true }),
              selected: true,
            },
            { value: "qa", label: "QA", sub: "No model yet", hint: "New chat", disabled: true },
            {
              value: "t1",
              label: "Fix the login",
              sub: "Web",
              badge: { label: "Waiting", tone: "warn" },
            },
          ],
          place: "inline",
        }),
    ),
  ],
  player: [
    col(
      "a recording with a tick per step",
      ui.playerFrameHTML({
        videoHTML: videoFrameHTML({ src: "", title: "Recording", play: false }),
        time: "0:12 / 0:48",
        ticks: [
          { at: 0, label: "Step 1" },
          { at: 30, label: "Step 2" },
          { at: 60, label: "Step 3", tone: "bad" },
          { at: 85, label: "Step 4", tone: "off" },
        ],
        caption: "Add two shirts to the cart",
      }),
    ),
  ],
  progress: [
    col(
      "bar",
      ui.progressBarHTML(
        [
          { value: 5, tone: "ok", label: "Done" },
          { value: 2, tone: "accent", label: "Running" },
          { value: 1, tone: "danger", label: "Failed" },
        ],
        { total: 10, label: "Tasks" },
      ),
    ),
    col("meter", ui.meterHTML(82, { label: "Disk", thresholds: true })),
    col(
      "a named meter",
      ui.meterRowHTML({
        label: "/data",
        mono: true,
        tagsHTML: ui.badgeHTML("Database"),
        text: "82%",
        value: 82,
        thresholds: true,
        sub: "82 GB of 100 GB, 18 GB free",
      }),
    ),
    row("with text", ui.progressHTML({ done: 3, total: 8 })),
  ],
  prop: [
    col(
      "rows",
      `<div class="${ui.propListClasses()}">` +
        ui.propRowHTML({
          name: "owner",
          label: "Owner",
          icon: "user",
          valueHTML: "Ana Ruiz",
          edit: "Change owner",
        }) +
        ui.propRowHTML({
          name: "due",
          label: "Due",
          icon: "calendar",
          valueHTML: ui.propEmptyHTML("No date"),
        }) +
        `</div>`,
    ),
  ],
  "run-steps": [
    col(
      "steps with their checks",
      ui.runStepsHTML(
        [
          { label: "Open the store", lead: "1", time: "0:00" },
          {
            label: "Add two shirts to the cart",
            lead: "2",
            time: "0:09",
            state: "bad",
            current: true,
            belowHTML: ui.checkResultsHTML([
              { label: "The cart opens", state: "ok", action: { label: "0:09", attrs: noop } },
              {
                label: "The total is $ 24",
                state: "bad",
                compare: [
                  { label: "Expected", text: "$ 24" },
                  { label: "Saw", text: "$ 12" },
                ],
              },
              { label: "The button is on", state: "none", note: "not reached" },
            ]),
          },
          { label: "Pay", lead: "3", state: "pending" },
        ],
        { ruled: true, label: "Steps" },
      ),
    ),
    col(
      "small, as a trail with the state in front",
      ui.runStepsHTML(
        [
          { label: "Open the store", leadIcon: "check" },
          { label: "Add a shirt", leadIcon: "loader", state: "doing" },
          { label: "Close the banner", leadIcon: "minus", state: "dropped" },
        ],
        { size: "sm", label: "Trail" },
      ),
    ),
    col(
      "a track: a bar per step, a mark per check",
      ui.runTrackHTML(
        [
          { label: "Open the store", state: "ok" },
          { label: "The cart opens", state: "ok", check: true },
          { label: "Add a shirt", state: "doing", current: true },
          { label: "The total is $ 24", state: "bad", check: true },
          { label: "Pay", state: "pending" },
        ],
        { label: "Recorded steps" },
      ),
    ),
  ],
  secret: [
    col(
      "saved, being removed, new",
      `<div class="secret-list">${
        ui.secretRowHTML({
          name: "ADMIN_PASSWORD",
          status: "Saved",
          actionsHTML: button("Replace", { size: "sm" }) + button("Remove", { size: "sm" }),
        }) +
        ui.secretRowHTML({
          name: "OLD_TOKEN",
          status: "Removed on save",
          removing: true,
          actionsHTML: button("Undo", { size: "sm" }),
        }) +
        ui.secretRowHTML({
          nameField: { label: "Name", placeholder: "ADMIN_EMAIL" },
          valueField: { label: "Value", type: "password", placeholder: "Value" },
          actionsHTML: button("Remove", { size: "sm" }),
        })
      }</div>`,
    ),
  ],
  segmented: [
    row(
      "text, icons",
      ui.segmentedHTML(
        "g-view",
        [
          { value: "list", label: "List" },
          { value: "board", label: "Board", count: 3, countTone: "warn" },
        ],
        "list",
        { label: "View" },
      ) +
        ui.segmentedHTML(
          "g-theme",
          [
            { value: "light", label: "Light", icon: "sun" },
            { value: "dark", label: "Dark", icon: "moon" },
          ],
          "light",
          { label: "Theme", iconOnly: true },
        ),
    ),
  ],
  shell: [
    col(
      "parts of the rail",
      '<div class="shell-part">' +
        ui.listRowHTML({
          href: "#shell",
          leadHTML: ui.icoSvg("home"),
          title: "Inbox",
          current: true,
        }) +
        ui.listRowHTML({ href: "#shell", leadHTML: ui.icoSvg("folder"), title: "Projects" }) +
        '</div><div class="shell-part shell-part-ruled">' +
        ui.listRowHTML({ href: "#shell", leadHTML: ui.icoSvg("settings"), title: "Settings" }) +
        "</div>",
    ),
  ],
  skeleton: [
    col(
      "shapes",
      each(["line", "block", "chip"] as const, (shape) => ui.skeletonHTML({ shape, tag: "div" })),
    ),
  ],
  stat: [
    col(
      "tiles",
      ui.statGroupHTML([
        ui.statTileHTML({ label: "Runs", value: 128, sub: "Last 7 days" }),
        ui.statTileHTML({ label: "Failed", value: 3, tone: "danger" }),
        ui.statTileHTML({ label: "Disk", value: "82%", meter: { value: 82, thresholds: true } }),
      ]),
    ),
  ],
  steps: [
    col(
      "states",
      ui.stepListHTML([
        { title: "Add a repository", state: "done" },
        {
          title: "Connect an engine",
          state: "now",
          detail: "One is enough",
          action: { label: "Connect" },
        },
        { title: "Create a task", state: "pending" },
      ]),
    ),
    col(
      "a track that scrolls: a step skipped, the current one opens its picker, an approval ahead",
      ui.stepListHTML(
        [
          { title: "Spec", state: "done" },
          { title: "Design", state: "skipped" },
          {
            title: "Build",
            state: "now",
            pick: { label: "Stage Build. Change it", attrs: { "aria-haspopup": "true" } },
          },
          { title: "Review", state: "pending", lock: "Needs approval: push" },
        ],
        { track: true, attrs: { "aria-label": "Stages" } },
      ),
    ),
    col(
      "a track with nothing running",
      ui.stepListHTML(
        [
          { title: "Spec", state: "done" },
          { title: "Build", state: "paused" },
          { title: "Review", state: "pending" },
        ],
        { track: true, attrs: { "aria-label": "Stages" } },
      ),
    ),
  ],
  swatch: [
    row(
      "colours and glyphs",
      ui.swatchPickerHTML({ label: "Colour", items: swatches, selected: "blue" }) +
        ui.swatchPickerHTML({
          label: "Icon",
          kind: "glyph",
          items: ["tt-bug", "tt-feature", "tt-book"].map((i) => ({ value: i, label: i, icon: i })),
          selected: "tt-bug",
        }),
    ),
  ],
  table: [
    col(
      "rows, tones and detail",
      ui.tableHTML(
        [{ label: "Name", width: "fill" }, { label: "State" }, { label: "Cost", num: true }],
        [
          { cells: ["Fix the login", { html: ui.badgeHTML("Done", "ok") }, "$0.42"] },
          {
            cells: ["Update the docs", { html: ui.badgeHTML("Failed", "danger") }, "$0.10"],
            tone: "danger",
          },
          { cells: ["Opens on click", { html: ui.badgeHTML("Queued") }, "$0.00"], opens: true },
        ],
        { label: "Tasks" },
      ),
    ),
    col(
      "a row named by its link, an identifier and a quiet column",
      ui.tableHTML(
        [{ label: "Key", width: "fill" }, { label: "Id" }, { label: "Used", quiet: true }],
        [
          {
            cells: [
              { html: ui.cellLinkHTML({ text: "Production", strong: true, attrs: noop }) },
              { html: ui.cellCodeHTML("key-7Qa") },
              "2 h ago",
            ],
          },
        ],
        { label: "Keys" },
      ),
    ),
    col(
      "a tree of rows, one of them a match",
      ui.tableHTML(
        [{ label: "Task", width: "fill" }, { label: "State" }],
        [
          {
            opens: true,
            cells: [
              {
                html: ui.cellTreeHTML({
                  toggle: { label: "Hide 1 subtask", expanded: true, attrs: noop },
                  html: ui.cellLinkHTML({ text: "Fix the login", strong: true, attrs: noop }),
                }),
              },
              { html: ui.badgeHTML("Running", "ok") },
            ],
          },
          {
            opens: true,
            marked: true,
            cells: [
              {
                html: ui.cellTreeHTML({
                  child: true,
                  html: ui.cellLinkHTML({ text: "Write the test", strong: true, attrs: noop }),
                }),
              },
              { html: ui.badgeHTML("Queued", "neutral") },
            ],
          },
        ],
        { label: "Tree" },
      ),
    ),
    col("empty", ui.tableHTML([{ label: "Name" }], [], { empty: "No tasks yet", label: "Empty" })),
  ],
  tabs: [
    col(
      "variants",
      each(["underline", "pill", "vertical"] as const, (variant) =>
        ui.tabsHTML({
          variant,
          label: variant,
          idPrefix: `g-${variant}`,
          active: "one",
          panels: false,
          items: [
            { id: "one", label: "Activity", count: 4 },
            { id: "two", label: "Files" },
            { id: "three", label: "Disabled", disabled: true },
          ],
        }),
      ),
    ),
    col(
      "led by an avatar",
      ui.tabsHTML({
        variant: "pill",
        label: "Conversations",
        idPrefix: "g-av",
        items: [
          { id: "dev", label: "Developer", avatar: { kind: "agent", name: "dev", letters: true } },
          { id: "new", label: "New chat", icon: "plus" },
        ],
      }),
    ),
  ],
  tag: [
    row(
      "colours",
      each(ui.CHIP_COLORS, (color) => ui.tagHTML(color, { color, dot: true })),
    ),
    row(
      "tones",
      each(["neutral", "muted", "special", "ok", "warn", "danger"] as const, (tone) =>
        ui.tagHTML(tone, { tone }),
      ) +
        ui.tagHTML("removable", { removable: true }) +
        ui.tagHTML("opens a menu", { menu: true, attrs: noop }),
    ),
    row(
      "priority",
      each(["urgent", "high", "medium", "low"], (l) => ui.priorityTagHTML(l, l)),
    ),
  ],
  "talk-box": [
    col(
      "a text to send, with its choices",
      ui.talkBoxHTML({
        text: { label: "What to test", placeholder: "Add two shirts and check the total" },
        leadHTML: ui.selectHTML({
          size: "sm",
          options: [{ value: "s", label: "Staging" }],
          attrs: { "aria-label": "Environment" },
        }),
        send: { label: "Start" },
      }),
    ),
    col(
      "one line that also says what goes on",
      ui.talkBoxHTML({
        parts: [{ html: ui.noteHTML({ text: "The total was $ 14 and I expected $ 12." }) }],
        leadHTML: ui.mascotButtonHTML({ label: "Who tests", attrs: noop }),
        field: { label: "Ask for a change", who: "Tester", line: "Opens the cart" },
        send: { label: "Send" },
      }),
    ),
  ],
  "task-card": [
    row(
      "states",
      ui.taskCardHTML({ id: "g-1", attrs: { "data-title": "Fix the login" } }) +
        ui.taskCardHTML({ id: "g-2", flags: ["hl"], attrs: { "data-title": "Update the docs" } }),
    ),
  ],
  thumb: [
    row(
      "captures",
      each(["md", "sm"] as const, (size) =>
        ui.thumbHTML({ src: CAPTURE, label: "Capture 1", size, attrs: noop }),
      ),
    ),
    row("a video", ui.thumbHTML({ src: "", video: true, label: "Recording", attrs: noop })),
  ],
  toast: [
    row(
      "kinds",
      each(["ok", "err", "warn", "info"] as const, (k) =>
        button(k, { attrs: { "data-toast": k } }),
      ),
    ),
  ],
  token: [
    col(
      "a sentence that holds them",
      ui.tokenLineHTML(
        `Runs ${ui.tokenHTML({ label: "every Monday" })} on ${ui.tokenHTML({ label: "Staging" })}.`,
      ),
    ),
    row(
      "in a sentence",
      ui.tokenHTML({ label: "every Monday" }) + ui.tokenHTML({ label: "at 9:00", changed: true }),
    ),
  ],
  toolbar: [
    col(
      "filter bar",
      ui.filterBarHTML({
        label: "Filters",
        start:
          ui.searchHTML({ id: "g-search", placeholder: "Search", label: "Search" }) +
          ui.filterChipsHTML(
            [
              { value: "all", label: "All", count: 12 },
              { value: "mine", label: "Mine", count: 3 },
            ],
            "all",
          ),
        end: button("New", { size: "sm" }),
      }),
    ),
    row(
      "chips",
      ui.chipHTML({ label: "Owner", menu: true }) + ui.chipHTML({ label: "Open", active: true }),
    ),
  ],
  "video-viewer": [row("frame", videoFrameHTML({ src: "", title: "Recording" }))],
};

const text = "Text inside the box.";
const searchHead =
  ui.searchHTML({ id: "g-search-field", fluid: true, kbd: false, placeholder: "Search pages" }) +
  ui.kbdHTML("Esc", { size: "sm" });
export const OVERLAYS =
  each(["sm", "md", "lg"] as const, (size) =>
    ui.modalHTML({
      id: `g-modal-${size}`,
      title: `Modal ${size}`,
      size,
      bodyHTML: text,
      cancel: true,
      primary: { label: "Save", variant: "primary" },
    }),
  ) +
  ui.modalHTML({
    id: "g-modal-search",
    title: "Search",
    variant: "search",
    headHTML: searchHead,
    bodyHTML:
      ui.groupHeadHTML({ title: "Pages" }) +
      ui.listRowHTML({ href: "#modal", size: "sm", title: "Inbox" }) +
      ui.listRowHTML({ href: "#modal", size: "sm", title: "Projects" }),
    footHTML: ui.noteHTML({ size: "xs", text: "Arrows to move, Enter to open" }),
  }) +
  ui.drawerHTML({ id: "g-drawer", title: "Drawer", bodyHTML: text });

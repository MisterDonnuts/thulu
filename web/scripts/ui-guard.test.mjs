import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  compare,
  exceptionErrors,
  exceptionId,
  families,
  findings,
  format,
  isLibrary,
  isSource,
  readJSON,
  scan,
} from "./ui-guard.mjs";

const scripts = dirname(fileURLToPath(import.meta.url));
const src = join(scripts, "..", "src");
const root = join(scripts, "..", "..");
const known = families(src);
const keys = (path, text) => findings(path, text).map((f) => `${f.rule}: ${f.key}`);

describe("ui guard rules", () => {
  it("lets a page lay out and nothing else", () => {
    const css = ".a { display: grid; gap: var(--s-3); width: 40px; margin: 0 auto }";
    expect(keys("styles/a.css", css)).toEqual([]);
    expect(keys("styles/a.css", ".a { padding: var(--s-3); color: red }")).toEqual([
      "look: .a { padding }",
      "look: .a { color }",
    ]);
  });

  it("asks for spacing tokens", () => {
    for (const v of ["7px", "calc(1px + 0.5rem)", "0 -4px", "var(--s-3) 10px"])
      expect(keys("styles/a.css", `.a { margin: ${v} }`), v).toHaveLength(1);
    for (const v of ["0", "0px", "auto", "var(--s-3)", "calc(-1 * var(--s-2))"])
      expect(keys("styles/a.css", `.a { margin: ${v} }`), v).toEqual([]);
  });

  it("reads selectors a class name would hide", () => {
    for (const sel of [":is(.btn)", "[class*=btn]", "button", ".x .btn .ico"])
      expect(keys("styles/a.css", `${sel} { background: red }`), sel).toHaveLength(1);
  });

  it("names the media query, so a copy inside another one is new", () => {
    const css = "@media (max-width: 9px) { .a { color: red } }";
    expect(keys("styles/a.css", css)).toEqual(["look: @media (max-width: 9px) .a { color }"]);
  });

  it("finds raw controls in templates, strings and the DOM", () => {
    expect(keys("pages/a.astro", '<button class="mine x">a</button>')).toEqual([
      "control: button.mine",
    ]);
    expect(keys("lib/a.ts", "// <button>\nconst h = `<select ${x}>`;")).toEqual([
      "control: select",
    ]);
    expect(keys("lib/a.ts", 'document.createElement("button")')).toEqual([
      "control: createElement button",
    ]);
    expect(keys("pages/a.astro", "<Button />")).toEqual([]);
  });

  it("finds looks written inline", () => {
    expect(keys("lib/a.ts", '`<p style="color:red">`')).toHaveLength(1);
    expect(keys("lib/a.ts", 'el.style.background = "red"')).toHaveLength(1);
    expect(keys("lib/a.ts", '`<p style="--pct:${n}%">`')).toEqual([]);
  });

  it("leaves the library alone, not the features beside it", () => {
    expect(isLibrary("styles/primitives/button.css")).toBe(true);
    expect(isLibrary("components/Button.astro")).toBe(true);
    expect(isLibrary("features/ChatDrawer.astro")).toBe(false);
    expect(isLibrary("styles/features/chat.css")).toBe(false);
    expect(isLibrary("features/board/ColumnEditor.astro")).toBe(false);
  });
});

describe("ui guard bypasses", () => {
  const rules = (path, text) => findings(path, text).map((f) => f.rule);

  it.each([
    ["setAttribute", 'el.setAttribute("style", "color:red;padding:9px")', "inline"],
    ["cssText", 'el.style.cssText = "color:red"', "inline"],
    ["a cssText nobody can read", "el.style.cssText = css", "unseen"],
    ["setProperty", 'el.style.setProperty("color", "red")', "inline"],
    ["a property name nobody can read", "el.style.setProperty(name, value)", "unseen"],
    ["a style key", 'el.style["color"] = "red"', "inline"],
    ["a compound assignment", 'el.style.color ||= "red"', "inline"],
    ["Object.assign", 'Object.assign(el.style, { color: "red" })', "inline"],
    ["attrsHTML", 'attrsHTML({ style: "color:red" })', "inline"],
    ["an escaped quote", 'const h = "<p style=\\"color:red\\">";', "inline"],
    ["a look after a quoted value", "`<p style=\"width:${x ? '1' : '2'}px;color:red\">`", "inline"],
    ["a look after a comparison", '`<p style="width:${a > b ? 1 : 2}px;color:red">`', "inline"],
    ["a style that is all variable", '`<p style="${css}">`', "unseen"],
    ["a token set from a script", 'el.style.setProperty("--accent", "red")', "token"],
    ["a token set inline", '`<p style="--accent:red">`', "token"],
    ["a tag in capitals", "`<BUTTON>x</BUTTON>`", "control"],
    ["createElement in capitals", 'document.createElement("BUTTON")', "control"],
    ["createElement with a type", 'document.createElement<"button">("button")', "control"],
    ["createElement by constant", 'const T = "button";\ndocument.createElement(T)', "control"],
    ["createElement by argument", "document.createElement(tag)", "unseen"],
    ["createElementNS", 'document.createElementNS("http://www.w3.org/2000/svg", "svg")', "control"],
    ["a tag from a variable", '`<${tag} class="x">`', "unseen"],
    ["a tag in two pieces", '"<" + "button>"', "unseen"],
    ["a role on a div", '`<div role="button" tabindex="0">x</div>`', "role"],
    ["a role set later", 'el.setAttribute("role", "button")', "role"],
    ["a comment opened in a string", 'a = " /*"; b = "<button>"; c = " */";', "control"],
    ["a style tag around a control", "`<style>.x{}<button>x</button></style>`", "sheet"],
    ["a sheet built by hand", "new CSSStyleSheet()", "sheet"],
    ["code kept in a test file", 'import { page } from "../page.test";', "file"],
  ])("finds %s", (_, code, rule) => {
    expect(rules("lib/a.ts", code)).toContain(rule);
  });

  it.each([
    ["a style held in a constant", '---\nconst s = "color:red";\n---\n<p style={s} />', "inline"],
    [
      "a style that comes from outside",
      "---\nconst { s } = Astro.props;\n---\n<p style={s} />",
      "unseen",
    ],
    ["a style object", '<p style={{ color: "red" }} />', "inline"],
    ["a style chosen in place", "<p style={on ? `color:red` : undefined} />", "inline"],
    ["a stylesheet of its own", '<link rel="stylesheet" href="/x.css" />', "sheet"],
    ["a role on a div", '<div role="button" tabindex="0">x</div>', "role"],
  ])("finds %s in a page", (_, code, rule) => {
    expect(rules("pages/a.astro", code)).toContain(rule);
  });

  it("finds tokens, imports and animations a page has no business writing", () => {
    expect(keys("styles/a.css", ".p .btn { --accent: red; --s-3: 40px; --r-md: 0 }")).toEqual([
      "token: .p .btn { --accent }",
      "token: .p .btn { --s-3 }",
      "token: .p .btn { --r-md }",
    ]);
    for (const css of [
      '@import url("https://x.example/a.css");',
      "@keyframes octopus-spin { to { color: red } }",
      "@starting-style { .a { color: red } }",
      "@font-face { font-family: x }",
      ".a { grid-gap: 7px }",
      ".a { margin: 2ch }",
    ])
      expect(keys("styles/a.css", css), css).toHaveLength(1);
  });

  it("reads every place that ships markup and refuses what it cannot read", () => {
    expect(rules("i18n/raw.ts", "`<button>`")).toEqual(["control"]);
    expect(rules("i18n/virtual.d.ts", "`<button>`")).toEqual(["control"]);
    expect(rules("i18n/locales/en/a.json", '{ "a": "<a style=\\"color:red\\">x</a>" }')).toEqual([
      "inline",
    ]);
    for (const path of ["lib/a.mjs", "lib/a.tsx", "styles/a.scss", "../public/x.css"]) {
      expect(isSource(path), path).toBe(true);
      expect(rules(path, ""), path).toEqual(["file"]);
    }
    expect(rules("../public/boot/a.js", 'document.createElement("button")')).toEqual(["control"]);
  });

  it("keeps looks out of the library's own markup", () => {
    expect(rules("components/Rogue.astro", '<button style="color:red">x</button>')).toEqual([
      "inline",
    ]);
    expect(rules("components/Rogue.astro", "<style>.x { color: red }</style>")).toEqual(["sheet"]);
    expect(rules("lib/ui/rogue.ts", 'el.style.color = "red"')).toEqual(["inline"]);
  });

  it("lets pages lay out, animate their own data and read markup", () => {
    for (const code of [
      'el.style.setProperty("--pct", "40%")',
      "el.style.width = `${n}px`",
      'el.setAttribute("style", "width:40px")',
      '`<p style="--stat-min:100%;width:${n}px">`',
      'document.createElement(wide ? "span" : "a")',
      "const f = (x: Promise<Table>): Select<Button> => x;",
      "root.querySelector('[role=\"radio\"]')",
      "const re = /[\"'`]/; const url = 'https://x.example'; // <button>",
      "/* <button> */",
      '`${a ? `<p>${b /* <button> */}</p>` : ""}`',
    ])
      expect(rules("lib/a.ts", code), code).toEqual([]);
    const css =
      "@keyframes mine { to { opacity: 0 } } .a { --stat-min: 100%; width: 3px; inset: 7px }";
    expect(keys("styles/a.css", css)).toEqual([]);
  });
});

describe("ui guard exceptions", () => {
  const today = new Date("2030-01-01");
  const good = {
    file: "lib/a.ts",
    finding: "control: svg",
    reason: "computed-value",
    why: "The path is drawn from the points of the series and the chart family only draws bars and lines",
    tried: ["chart", "progress"],
    expires: "2030-03-01",
  };

  it("accepts a complete one", () => {
    expect(exceptionErrors(good, known, today)).toEqual([]);
  });

  it.each([
    ["an open reason", { reason: "missing-variant" }],
    ["an inherited key as reason", { reason: "toString" }],
    ["a short why", { why: "one-off case" }],
    ["one family tried", { tried: ["chart", "chart"] }],
    ["an unknown family", { tried: ["chart", "nope"] }],
    ["no date", { expires: undefined }],
    ["a past date", { expires: "2029-12-01" }],
    ["a far date", { expires: "2031-01-01" }],
  ])("rejects %s", (_, change) => {
    expect(exceptionErrors({ ...good, ...change }, known, today)).not.toEqual([]);
  });

  it("covers one occurrence and goes stale without it", () => {
    const one = findings("lib/a.ts", "`<svg>`");
    const two = findings("lib/a.ts", "`<svg>`; `<svg>`");
    expect(compare(one, {}, [good])).toEqual({ fresh: [], stale: [] });
    expect(compare(two, {}, [good]).fresh).toHaveLength(2);
    expect(compare([], {}, [good]).stale).toHaveLength(1);
  });

  it("loses its approval when any field changes", () => {
    for (const change of [{ why: good.why + " today" }, { expires: "2030-03-02" }, { file: "b" }])
      expect(exceptionId({ ...good, ...change })).not.toBe(exceptionId(good));
  });
});

describe("ui guard commands", () => {
  let web;
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT|GITHUB)_|^UI_BASE$/.test(k)) delete env[k];
  const run = (extra, ...a) =>
    spawnSync("node", [join(web, "scripts", "ui-guard-cli.mjs"), ...a], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  const cli = (...a) => run({}, ...a);
  const hook = (event, path) =>
    spawnSync("node", [join(web, "scripts", "ui-guard-cli.mjs"), "hook"], {
      encoding: "utf8",
      env,
      input: JSON.stringify({ hook_event_name: event, tool_input: { file_path: join(web, path) } }),
    });
  const put = (path, text) => {
    mkdirSync(dirname(join(web, path)), { recursive: true });
    writeFileSync(join(web, path), text);
  };
  const git = (...a) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a],
      { cwd: dirname(web), env, encoding: "utf8" },
    ).trim();
  const commit = (message = "x") => {
    git("add", "-A");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  const commitTwice = () => {
    for (const text of ["1", "2"]) {
      put("README.md", text);
      commit();
    }
  };
  const debt = (value) => put("scripts/ui-debt.json", JSON.stringify(value));
  const RED = ".a { color: red }";
  const ONE = { "look: .a { color }": 1 };

  beforeEach(() => {
    web = join(mkdtempSync(join(tmpdir(), "ui-guard-")), "web");
    mkdirSync(join(web, "scripts"), { recursive: true });
    const copied = /^(ui-guard|primitives-guard|css-rules)[\w-]*\.mjs$/;
    for (const f of readdirSync(scripts).filter((n) => copied.test(n)))
      cpSync(join(scripts, f), join(web, "scripts", f));
    put("src/styles/tokens.css", ":root {\n  --accent: blue;\n}");
    put("src/styles/primitives/button.css", ".btn { color: red }");
    put("src/styles/primitives/table.css", ".table { color: red }");
    put("src/styles/a.css", RED);
    debt({ "styles/a.css": ONE });
    for (const f of ["ui-exceptions", "ui-exceptions-approved"]) put(`scripts/${f}.json`, "[]");
    put("scripts/primitives-guard.exceptions.json", "{}");
    git("init", "-q", "-b", "main");
    commit();
  });
  afterEach(() => rmSync(dirname(web), { recursive: true, force: true }));

  it("passes known debt, fails new and asks to shrink what is gone", () => {
    expect(cli("check").status).toBe(0);
    put("src/styles/a.css", ".a { color: red } .b { color: red }");
    expect(cli("check").stderr).toContain(".b { color }");
    expect(cli("shrink").stdout).toContain("1 -> 1");
    expect(cli("check").status).toBe(1);
    put("src/styles/a.css", "");
    expect(cli("check").stderr).toContain("ui:shrink");
    expect(cli("shrink").stdout).toContain("1 -> 0");
    expect(cli("check").status).toBe(0);
  });

  it("tells the editor about new findings only", () => {
    expect(hook("PostToolUse", "src/styles/a.css").status).toBe(0);
    put("src/styles/a.css", ".a { color: red; padding: 1px }");
    const r = hook("PostToolUse", "src/styles/a.css");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("{ padding }");
    expect(hook("PostToolUse", "src/styles/primitives/button.css").status).toBe(0);
  });

  it("keeps the debt and the approvals out of an editor's hands", () => {
    expect(hook("PreToolUse", "scripts/ui-debt.json").status).toBe(2);
    expect(hook("PreToolUse", "scripts/ui-exceptions-approved.json").status).toBe(2);
    expect(hook("PreToolUse", "scripts/ui-exceptions.json").status).toBe(0);
  });

  it("holds a release until every exception is approved", () => {
    expect(cli("release").status).toBe(0);
    const e = { file: "lib/a.ts", finding: "control: svg", reason: "x", why: "y", tried: [] };
    put("scripts/ui-exceptions.json", JSON.stringify([e]));
    expect(cli("release").status).toBe(1);
    put("scripts/ui-exceptions-approved.json", JSON.stringify([{ id: exceptionId(e) }]));
    expect(cli("release").status).toBe(0);
  });

  it("fails debt that a branch adds to the list, in the file where it adds it", () => {
    git("switch", "-qc", "work");
    put("src/lib/raw.ts", "export const h = `<button>`;");
    debt({ "styles/a.css": ONE, "lib/raw.ts": { "control: button": 1 } });
    commit();
    const r = cli("check");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("lib/raw.ts control: button: 0 -> 1");
  });

  it("does not trade debt between files", () => {
    git("switch", "-qc", "work");
    put("src/styles/a.css", "");
    put("src/styles/b.css", RED);
    debt({ "styles/b.css": ONE });
    expect(cli("check").stderr).toContain("styles/b.css look: .a { color }: 0 -> 1");
  });

  it("follows a file that was renamed, once and without extra debt", () => {
    git("switch", "-qc", "work");
    git("mv", "web/src/styles/a.css", "web/src/styles/b.css");
    debt({ "styles/b.css": ONE });
    const r = cli("check");
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("DEBT MOVED styles/a.css -> styles/b.css");
    put("src/styles/c.css", RED);
    debt({ "styles/b.css": ONE, "styles/c.css": ONE });
    expect(cli("check").stderr).toContain("styles/c.css look: .a { color }: 0 -> 1");
  });

  it("does not let paid debt come back, committed or not", () => {
    put("src/styles/a.css", "");
    debt({});
    commit();
    git("switch", "-qc", "work");
    put("src/styles/a.css", RED);
    debt({ "styles/a.css": ONE });
    expect(cli("check").stderr).toContain("0 -> 1");
    commit();
    expect(cli("check").stderr).toContain("0 -> 1");
  });

  it("compares a commit on main with the one before it, or with the base it is given", () => {
    const start = git("rev-parse", "HEAD");
    put("src/styles/b.css", RED);
    debt({ "styles/a.css": ONE, "styles/b.css": ONE });
    commit();
    expect(cli("check").stderr).toContain("styles/b.css");
    put("README.md", "x");
    commit();
    expect(cli("check").status).toBe(0);
    expect(run({ UI_BASE: start }, "check").stderr).toContain("styles/b.css");
  });

  it("starts from the commit that brought the list when the base has none", () => {
    const start = git("rev-parse", "HEAD");
    git("switch", "-q", "--orphan", "old");
    put("README.md", "x");
    commit();
    git("branch", "-qf", "main", "old");
    git("switch", "-qc", "work");
    git("checkout", "-q", start, "--", "web");
    commit();
    expect(cli("check").status).toBe(0);
    put("src/styles/b.css", RED);
    debt({ "styles/a.css": ONE, "styles/b.css": ONE });
    commit();
    expect(cli("check").stderr).toContain("styles/b.css look: .a { color }: 0 -> 1");
  });

  it("fails when it has nothing to compare with", () => {
    expect(run({ UI_BASE: "0".repeat(40) }, "check").stderr).toContain("names no commit");
    commitTwice();
    const copy = join(dirname(web), "..", `${basename(dirname(web))}-shallow`);
    git("clone", "-q", "--depth", "1", `file://${dirname(web)}`, copy);
    const whole = web;
    web = join(copy, "web");
    for (const cmd of ["check", "release"]) {
      expect(cli(cmd).status, cmd).toBe(1);
      expect(cli(cmd).stderr, cmd).toContain("fetch --unshallow");
    }
    rmSync(join(copy, ".git"), { recursive: true });
    expect(cli("check").status).toBe(1);
    rmSync(copy, { recursive: true });
    web = whole;
  });

  it("holds restyled primitives to what the base had", () => {
    const listed = { "styles/a.css": [".x .btn"] };
    git("switch", "-qc", "work");
    put("src/styles/a.css", `${RED} .x .btn { gap: 0 }`);
    put("scripts/primitives-guard.exceptions.json", JSON.stringify(listed));
    expect(cli("check").stderr).toContain("styles/a.css .x .btn: 0 -> 1");
  });

  it("lists apart what a new rule finds in old code, and adopts only that", () => {
    put("src/lib/old.ts", "export const h = `<button>`;");
    commit();
    git("switch", "-qc", "work");
    put("src/lib/new.ts", "export const h = `<select>`;");
    const r = cli("check");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(
      /lib\/new\.ts:1[^]*does not name it:\n {2}1 {2}lib\/old\.ts \[control\]/,
    );
    expect(cli("adopt").stdout).toContain("1 -> 2");
    const after = cli("check").stderr;
    expect(after).toContain("lib/new.ts:1");
    expect(after).not.toContain("lib/old.ts");
  });

  it("announces a change to the approvals, the debt or the guard", () => {
    git("switch", "-qc", "work");
    expect(cli("check").stdout).not.toContain("OWNER REVIEW");
    const approval = { id: "abc", file: "lib/a.ts", finding: "control: svg" };
    put("scripts/ui-exceptions-approved.json", JSON.stringify([approval]));
    commit();
    const summary = join(web, "summary.md");
    const r = run({ GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary }, "check");
    expect(r.stdout).toContain("OWNER REVIEW");
    expect(r.stdout).toContain("NEW APPROVAL abc: lib/a.ts control: svg");
    expect(r.stdout).toContain("::warning file=web/scripts/ui-exceptions-approved.json,");
    expect(readFileSync(summary, "utf8")).toContain("NEW APPROVAL abc");
  });

  it("holds a release whose debt grew since the last tag", () => {
    git("-c", "tag.gpgsign=false", "tag", "-am", "x", "v1.0.0");
    expect(cli("release").status).toBe(0);
    put("src/styles/b.css", RED);
    debt({ "styles/a.css": ONE, "styles/b.css": ONE });
    commit();
    commitTwice();
    expect(cli("release").stderr).toContain("styles/b.css look: .a { color }: 0 -> 1");
  });

  it("measures a release from the first list while no tag has one", () => {
    debt({ "styles/a.css": { "look: .a { color }": 2 } });
    expect(cli("release").stderr).toContain("1 -> 2");
  });

  it("names the component of each input type", () => {
    const fix = (type) => findings("lib/a.ts", `'<input type="${type}">'`)[0].fix;
    expect(fix("checkbox")).toContain("Check");
    expect(fix("file")).toContain("DropZone");
    expect(fix("text")).toContain("Input");
  });

  it("only recommends functions that exist", () => {
    const text = readFileSync(join(scripts, "ui-guard-markup.mjs"), "utf8");
    const names = [...text.matchAll(/ \/ (\w+)\(\)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(8);
    const ui = readdirSync(join(src, "lib", "ui"))
      .filter((n) => !n.endsWith(".test.ts"))
      .map((n) => readFileSync(join(src, "lib", "ui", n), "utf8"))
      .join("\n");
    for (const n of new Set(names))
      expect(ui, n).toMatch(new RegExp(`export (async )?function ${n}\\b`));
  });
});

describe("ui guard on this tree", () => {
  const debt = readJSON(join(scripts, "ui-debt.json"));
  const exceptions = readJSON(join(scripts, "ui-exceptions.json"));
  const { fresh, stale } = compare(scan(src), debt, exceptions);

  it("finds no look or control outside the library beyond the listed debt", () => {
    expect(
      fresh.map(format),
      "use a component, add a variant to its family, or create a component in the library",
    ).toEqual([]);
  });

  it("lists no debt that is already paid", () => {
    expect(stale, "run npm run ui:shrink").toEqual([]);
  });

  it("holds only complete exceptions", () => {
    expect(
      exceptions.flatMap((e) => exceptionErrors(e, known).map((m) => `${e.finding}: ${m}`)),
    ).toEqual([]);
  });

  it("runs in the PR, in make check and in the release, past the npm scripts", () => {
    const makefile = readFileSync(join(root, "Makefile"), "utf8");
    const run = (cmd) => `node $(WEB_DIR)/scripts/ui-guard-cli.mjs ${cmd}`;
    expect(makefile).toContain(`\nui-check:\n\t${run("check")}\n`);
    expect(makefile).toMatch(/^check:.* ui-check /m);
    expect(makefile.slice(makefile.search(/^release:/m))).toContain(`@${run("release")} \\\n`);
    const workflow = readFileSync(join(root, ".github", "workflows", "octopus-ci.yml"), "utf8");
    const job = workflow.split(/^ {2}(?=[\w-]+:$)/m).find((j) => j.includes("make ui-check"));
    expect(job).toContain("fetch-depth: 0");
    expect(job).toContain(
      "UI_BASE: ${{ github.event.pull_request.base.sha || github.event.before }}",
    );
    expect(job).not.toContain("continue-on-error");
  });
});

describe("every piece of the library", () => {
  const readme = readFileSync(join(src, "components", "README.md"), "utf8");
  const list = (dir, re) => readdirSync(join(src, dir)).filter((n) => re.test(n));
  const parity = list("components", /^parity.*\.test\.ts$/)
    .map((n) => readFileSync(join(src, "components", n), "utf8"))
    .join("\n");
  const NO_TWIN = ["IconSprite", "KbdHelp", "ToastStack"];

  it("has its place in the catalog", () => {
    const missing = [
      ...list("components", /\.astro$/).filter((n) => !readme.includes(`\`${n}\``)),
      ...list("lib/ui", /^(?!.*\.test\.ts$).*\.ts$/).filter(
        (n) =>
          !readme.includes(`lib/ui/${n}`) &&
          /^export (?!\{\})/m.test(readFileSync(join(src, "lib", "ui", n), "utf8")),
      ),
      ...known.filter((f) => !readme.includes(`| \`${f}\``)),
    ];
    expect(missing, "add a row to src/components/README.md").toEqual([]);
  });

  it("is compared with its twin", () => {
    const names = list("components", /\.astro$/).map((n) => n.slice(0, -6));
    const loose = names.filter((n) => !parity.includes(`"./${n}.astro"`));
    expect(loose, "add it to a parity test").toEqual(NO_TWIN);
  });
});

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CONTROLS = {
  button: "Button / buttonHTML()",
  input: "Input / inputHTML()",
  select: "Select / selectHTML()",
  textarea: "Textarea / textareaHTML()",
  table: "Table / tableHTML()",
  dialog: "Modal / confirmDialog()",
  details: "Disclosure / disclosureHTML()",
  svg: "Icon / icoSvg()",
};
const INPUTS = {
  checkbox: "Check / checkHTML()",
  radio: "Check / checkHTML()",
  file: "DropZone / dropZoneHTML()",
  date: "DateInput / dateInputHTML()",
  time: "DateInput / dateInputHTML()",
  "datetime-local": "DateInput / dateInputHTML()",
};
const TAGS = Object.keys(CONTROLS).join("|");
const ROLES = "button|checkbox|radio|switch|textbox|combobox|slider|spinbutton";
const LOOK =
  "background|border|color|font|box-shadow|boxShadow|padding|opacity|outline|text-transform|letter-spacing";
const FIXES = {
  inline: "use a component variant",
  token: "only tokens.css sets a token: add a variant or a component",
  unseen: "write the tag, property or style as a literal, so the guard can read it",
};

const TOKENS = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "styles", "tokens.css");
const SIZE = /-(min|max|w|h|grow)$/;
let tokens;

export function isToken(name) {
  tokens ??= new Set(
    [...readFileSync(TOKENS, "utf8").matchAll(/^\s*(--[\w-]+)\s*:/gm)]
      .map((m) => m[1])
      .filter((t) => !SIZE.test(t)),
  );
  return tokens.has(name);
}

const blank = (s) => s.replace(/[^\n]/g, " ");

const REGEX_BEFORE =
  /(^|[(,=:[!&|?{};+\-*%~^<>]|(^|[^\w$.])(return|typeof|case|in|of|void|throw|do|else))$/;
const LITERAL = {
  '"': /"(?:\\[^]|[^"\\\n])*"?/y,
  "'": /'(?:\\[^]|[^'\\\n])*'?/y,
  "/": /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])*\/?/y,
};

export function stripComments(text) {
  const holes = [];
  let out = "";
  let before = "";
  let i = 0;
  const take = (to, erase) => {
    out += erase ? blank(text.slice(i, to)) : text.slice(i, to);
    i = to;
  };
  const template = () => {
    for (; i < text.length;) {
      if (text[i] === "\\") take(i + 2);
      else if (text.startsWith("${", i)) {
        holes.push(0);
        before = "";
        return take(i + 2);
      } else {
        const end = text[i] === "`";
        take(i + 1);
        if (end) break;
      }
    }
    before = "x";
  };
  while (i < text.length) {
    const c = text[i];
    if (text.startsWith("//", i) || text.startsWith("/*", i)) {
      const line = text[i + 1] === "/";
      const end = text.indexOf(line ? "\n" : "*/", i + 2);
      take(end < 0 ? text.length : end + (line ? 0 : 2), true);
    } else if (c === "`") {
      take(i + 1);
      template();
    } else if (c === '"' || c === "'" || (c === "/" && REGEX_BEFORE.test(before.trimEnd()))) {
      const re = LITERAL[c];
      re.lastIndex = i;
      take(i + re.exec(text)[0].length);
      before = "x";
    } else {
      take(i + 1);
      before = (before + c).slice(-12);
      if (!holes.length) continue;
      if (c === "{") holes[holes.length - 1]++;
      else if (c === "}" && holes[holes.length - 1]-- === 0) {
        holes.pop();
        template();
      }
    }
  }
  return out;
}

function split(path, text) {
  if (path.endsWith(".json")) return { html: text.replaceAll('\\"', '"'), js: "" };
  if (!path.endsWith(".astro")) return { html: "", js: stripComments(text) };
  let js = blank(text);
  const lift = (all, open, body, close, at) => {
    const from = at + open.length;
    js = js.slice(0, from) + stripComments(body) + js.slice(from + body.length);
    return open + blank(body) + close;
  };
  const html = text
    .replace(/^(---\n)([\s\S]*?)(\n---)/, lift)
    .replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/g, lift)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, blank)
    .replace(/<!--[\s\S]*?-->|\{\s*\/\*[\s\S]*?\*\/\s*\}|^[ \t]*\/\/.*$/gm, blank);
  return { html, js };
}

function lineOf(text, at) {
  return text.slice(0, at).split("\n").length;
}

function quoted(src, at) {
  const escaped = src[at] === "\\" ? 1 : 0;
  const open = src[at + escaped];
  if (!`"'\`{`.includes(open)) return /^[^\s>]*/.exec(src.slice(at))[0];
  const close = open === "{" ? "}" : open;
  let depth = 0;
  for (let i = at + escaped + 1; i < src.length; i++) {
    if (!depth && src[i] === close) return src.slice(at, i + 1);
    if (src[i] === "{" && (depth || open === "{" || src[i - 1] === "$")) depth++;
    else if (src[i] === "}" && depth) depth--;
  }
  return src.slice(at);
}

function rest(src, at) {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    if (`"'\``.includes(src[i])) i += quoted(src, i).length - 1;
    else if ("([{".includes(src[i])) depth++;
    else if (")]}".includes(src[i]) && depth-- === 0) return src.slice(at, i);
    else if (";,".includes(src[i]) && !depth) return src.slice(at, i);
  }
  return src.slice(at);
}

const LOOK_DECL = new RegExp(
  `(^|[;"'\`{,]|(?<!\\?\\s*)\\s)(${LOOK})(-[a-z]+|[A-Z]\\w*)?["']?\\s*:`,
);
const LOOK_NAME = new RegExp(`^(${LOOK})`);

function ruleOfStyle(value) {
  if (LOOK_DECL.test(value)) return "inline";
  if ([...value.matchAll(/(--[\w-]+)["']?\s*:/g)].some((m) => isToken(m[1]))) return "token";
  return undefined;
}

const ruleOfName = (name) =>
  LOOK_NAME.test(name) ? "inline" : isToken(name) ? "token" : undefined;

function constant(src, name) {
  const m = new RegExp(`\\b(?:const|let|var)\\s+${name}\\b[^=;\\n]*=\\s*`).exec(src);
  return m ? rest(src, m.index + m[0].length) : undefined;
}

function tagNames(src, expr) {
  const text = /^[\w$]+$/.test(expr.trim()) ? constant(src, expr.trim()) : expr;
  const m = /^(?:[^?]*\?\s*["'`]([\w-]+)["'`]\s*:)?\s*["'`]([\w-]+)["'`]\s*(?:,|$)/.exec(
    text ?? "",
  );
  return m
    ?.slice(1)
    .filter(Boolean)
    .map((n) => n.toLowerCase());
}

const role = (name) => ({
  rule: "role",
  key: name,
  fix: "use the component that carries this role",
});

const readable = (value) =>
  /["'`]|^\s*\{/.test(value) && !/^(["'`])\$\{[\w$.]+\}\1$/.test(value.trim());

function made(rule, key) {
  return { rule, key: key.replace(/\s+/g, " ").trim().slice(0, 60), fix: FIXES[rule] };
}

export function markupFindings(path, text) {
  const out = [];
  const { html, js } = split(path, text);
  const scan = (re, make, where = [html, js]) => {
    for (const src of where)
      for (const m of src.matchAll(re)) {
        const f = make(m, src);
        if (f.rule) out.push({ line: lineOf(src, m.index), ...f });
      }
  };

  scan(new RegExp(`<(${TAGS})(?=[\\s>/\`$])([^>]*)`, "gi"), (m, src) => {
    const name = m[1].toLowerCase();
    const component = src === html && /^[A-Z][a-z]/.test(m[1]);
    const generic = m[1] !== name && /[\w$]/.test(src[m.index - 1] ?? "");
    if (component || generic) return {};
    const cls = /class(?:Name)?=["'`]([\w-]+)/.exec(m[2])?.[1];
    const type = name === "input" && /type=["'`]([\w-]+)/.exec(m[2])?.[1];
    return {
      rule: "control",
      key: cls ? `${name}.${cls}` : name,
      fix: `use ${INPUTS[type] ?? CONTROLS[name]}`,
    };
  });
  scan(/\bcreateElement(NS)?(?:<[^()]*>)?\(\s*([^)]*)/g, (m, src) => {
    const names = tagNames(src, m[1] ? m[2].replace(/^[^,]*,/, "") : m[2]);
    if (!names) return made("unseen", m[0]);
    const name = names.find((n) => Object.hasOwn(CONTROLS, n));
    return name
      ? { rule: "control", key: `createElement ${name}`, fix: `use ${CONTROLS[name]}` }
      : {};
  });
  scan(
    /<\$\{([^}]*)|["'`]<["'`]\s*\+/g,
    (m, src) => {
      const names = m[1] && tagNames(src, m[1]);
      return names?.every((n) => !Object.hasOwn(CONTROLS, n)) ? {} : made("unseen", m[0]);
    },
    [js],
  );
  scan(new RegExp(`<([a-z][\\w-]*)\\b[^>]*?\\srole=\\\\?["'](${ROLES})\\b`, "g"), (m) =>
    Object.hasOwn(CONTROLS, m[1]) ? {} : role(m[2]),
  );
  scan(new RegExp(`\\bsetAttribute\\(\\s*["']role["'],\\s*["'](${ROLES})\\b`, "g"), (m) =>
    role(m[1]),
  );
  scan(/<style\b|<link\b[^>]*\bstylesheet\b|\bnew CSSStyleSheet\b|\binsertRule\(/g, (m) => ({
    rule: "sheet",
    key: m[0].startsWith("<") ? m[0].split(/\s/)[0] : m[0],
    fix: "styles live in src/styles or in the page's <style>",
  }));

  scan(/\bstyle=(?=\\?["'`{$])/g, (m, src) => {
    const value = quoted(src, m.index + m[0].length);
    const name = /^\{\s*([\w$]+)\s*\}$/.exec(value)?.[1];
    const read = name ? constant(js, name) : value;
    const rule = read === undefined || !readable(read) ? "unseen" : ruleOfStyle(read);
    if (rule !== "inline") return rule ? made(rule, m[0] + value) : {};
    return {
      ...made(rule, ""),
      key: value
        .split(/["'>]/, value[0] === "{" ? 1 : 2)
        .join("")
        .slice(0, 59)
        .trim(),
    };
  });
  scan(new RegExp(`\\.style\\.(${LOOK})\\w*\\s*(?:\\+|\\|\\||&&|\\?\\?)?=(?!=)`, "g"), (m) => ({
    rule: "inline",
    key: m[0].trim(),
    fix: "toggle a variant or hidden",
  }));
  scan(/\.style(?:\.setProperty\(|\[)\s*(["'`]?)([\w-]*)/g, (m) =>
    made(m[1] ? ruleOfName(m[2]) : "unseen", m[0]),
  );
  const WRITES =
    /\.style\.cssText\s*\+?=|\bsetAttribute\(\s*["'`]style["'`]\s*,|\bassign\([^,()]*\.style\s*,/g;
  scan(WRITES, (m, src) => {
    const value = rest(src, m.index + m[0].length);
    return made(readable(value) ? ruleOfStyle(value) : "unseen", m[0] + value);
  });
  scan(/(?<![\w$.?-])["']?style["']?:\s*(?=["'`])/g, (m, src) => {
    const value = quoted(src, m.index + m[0].length);
    return made(ruleOfStyle(value), m[0] + value);
  });
  scan(/\bfrom\s+["'](?:[^"']*\.test(?:\.\w+)?|[^"']*\/parity-[\w-]+)["']/g, (m) => ({
    rule: "file",
    key: m[0],
    fix: "test files are not scanned: move what the page uses out of it",
  }));
  return out;
}

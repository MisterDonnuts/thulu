// What "shiki/langs" resolves to (alias in astro.config.mjs), so the build does not ship every
// grammar; render.ts renders other files as plain text. Keys are the names @pierre/diffs's
// getFiletypeFromFileName returns, aliases included ("zsh" for .sh, "yml", "makefile").

type LangModule = Promise<{ default: unknown }>;

const shellscript = (): LangModule => import("shiki/langs/shellscript.mjs");
const yaml = (): LangModule => import("shiki/langs/yaml.mjs");
const make = (): LangModule => import("shiki/langs/make.mjs");
const markdown = (): LangModule => import("shiki/langs/markdown.mjs");
const dockerfile = (): LangModule => import("shiki/langs/dockerfile.mjs");

export const bundledLanguages: Record<string, () => LangModule> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  less: () => import("shiki/langs/less.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  astro: () => import("shiki/langs/astro.mjs"),
  markdown,
  md: markdown,
  yaml,
  yml: yaml,
  toml: () => import("shiki/langs/toml.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  shellscript,
  bash: shellscript,
  sh: shellscript,
  shell: shellscript,
  zsh: shellscript,
  dockerfile,
  docker: dockerfile,
  graphql: () => import("shiki/langs/graphql.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  make,
  makefile: make,
};

export function hasLanguage(lang: string): boolean {
  return Object.hasOwn(bundledLanguages, lang);
}

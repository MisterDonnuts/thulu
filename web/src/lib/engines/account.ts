const ENGINE_NAMES: Partial<Record<string, string>> = {
  "claude-code": "Claude Code", // i18n-ignore a product name
  codex: "OpenAI Codex", // i18n-ignore a product name
  opencode: "OpenCode", // i18n-ignore a product name
};

export function engineName(engine: string): string {
  return ENGINE_NAMES[engine] ?? engine;
}

export function accountName(a: { email?: string; org?: string }): string {
  return [a.email, a.org].filter(Boolean).join(" · ");
}

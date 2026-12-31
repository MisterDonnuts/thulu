const SHAPES = [
  /\bsk-[\w-]{16,}/,
  /\b(?:gh[opsur]_|github_pat_|glpat-|xox[abeoprs]-|npm_|hf_)[\w-]{10,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[\w-]{30,}/,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/,
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /:\/\/[^\s/:@]+:[^\s/@]+@/,
];

const NAMES =
  "pass(?:word|phrase|code|wd)s?|contraseñas?|secret(?:o|os|s)?|claves?|tokens?|api[ _-]?keys?|private[ _-]?keys?|credentials?|credencial(?:es)?";

const LABELLED = new RegExp(
  `(?:${NAMES})["'\`]?\\s*(?:[:=]|is|es)\\s*["'\`]?(?=\\S*\\d)(?=\\S*\\p{L})\\S{8,}`,
  "iu",
);
const NAMED = new RegExp(`(?<!\\p{L})(?:${NAMES})(?!\\p{L})`, "iu");

export function looksSecret(text: string): boolean {
  return SHAPES.some((shape) => shape.test(text)) || LABELLED.test(text);
}

export function namesSecret(text: string): boolean {
  return NAMED.test(text);
}

// Stands in for @pierre/diffs' utils/hostTheme.js (astro.config.mjs points the library's import
// here). The original appends a <style data-theme-css> to each file's shadow root, which the
// daemon's CSP (style-src-elem 'self') refuses: one console error and one
// securitypolicyviolation per painted file. This version never inserts a <style>: it hands the
// library a detached node whose text lives in a constructable sheet adopted by the same shadow
// root, which the CSP allows.
//
// FileDiff only reads and writes the node's textContent, compares its parentNode with the shadow
// root (to skip rewriting unchanged CSS) and calls remove() on clean-up, so that is all the node
// implements.

export class AdoptedThemeStyle {
  readonly sheet = new CSSStyleSheet();
  private text = "";

  constructor(readonly parentNode: ShadowRoot) {}

  get textContent(): string {
    return this.text;
  }

  set textContent(v: string | null) {
    this.text = v ?? "";
    this.sheet.replaceSync(this.text);
  }

  adopt(): void {
    const root = this.parentNode;
    if (!root.adoptedStyleSheets.includes(this.sheet))
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, this.sheet];
  }

  remove(): void {
    const root = this.parentNode;
    root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== this.sheet);
  }
}

export function upsertHostThemeStyle({
  shadowRoot,
  currentNode,
  themeCSS,
}: {
  shadowRoot: ShadowRoot;
  currentNode?: AdoptedThemeStyle;
  themeCSS: string;
}): AdoptedThemeStyle | undefined {
  if (themeCSS.trim() === "") {
    currentNode?.remove();
    return undefined;
  }
  let node = currentNode;
  if (node?.parentNode !== shadowRoot) {
    node?.remove();
    node = new AdoptedThemeStyle(shadowRoot);
  }
  if (node.textContent !== themeCSS) node.textContent = themeCSS;
  node.adopt();
  return node;
}

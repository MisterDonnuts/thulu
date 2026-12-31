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

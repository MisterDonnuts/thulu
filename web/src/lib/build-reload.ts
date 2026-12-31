export function scriptStem(src: string): string {
  const path = new URL(src, "http://x").pathname;
  return path.replace(/\.[^./]+\.js$/, "");
}

export function fromAnotherBuild(current: Iterable<string>, next: Iterable<string>): boolean {
  const have = new Map<string, string>();
  for (const src of current) have.set(scriptStem(src), new URL(src, "http://x").pathname);
  for (const src of next) {
    const old = have.get(scriptStem(src));
    if (old !== undefined && old !== new URL(src, "http://x").pathname) return true;
  }
  return false;
}

function moduleScripts(doc: Document): string[] {
  return [...doc.querySelectorAll<HTMLScriptElement>("script[type=module][src]")].map(
    (s) => s.getAttribute("src") ?? "",
  );
}

if (typeof document !== "undefined") {
  document.addEventListener("astro:before-preparation", (e) => {
    const loader = e.loader;
    e.loader = async () => {
      await loader();
      if (fromAnotherBuild(moduleScripts(document), moduleScripts(e.newDocument)))
        e.preventDefault();
    };
  });
}

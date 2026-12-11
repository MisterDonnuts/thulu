export function sourceLink(base: string, version: string): string {
  const repo = base.replace(/\/+$/, "");
  if (/^\d+\.\d+\.\d+$/.test(version) && /^https:\/\/github\.com\//.test(repo)) {
    return `${repo}/tree/v${version}`;
  }
  return repo;
}

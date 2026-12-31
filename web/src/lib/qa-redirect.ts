export const TESTS_PAGE = "/tests/";

export function qaRedirectTarget(search: string, hash = ""): string {
  const project = new URLSearchParams(search).get("project");
  const q = project ? `?${new URLSearchParams({ project }).toString()}` : "";
  return `${TESTS_PAGE}${q}${hash}`;
}

export function evidenceRedirectTarget(search: string, hash = ""): string {
  return `${TESTS_PAGE}${search}${hash}`;
}

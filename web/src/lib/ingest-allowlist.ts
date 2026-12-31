import type { IngestToken } from "./ingest";

export async function allowedCIDRs(
  read: () => Promise<IngestToken[] | null>,
  tokenID: string,
): Promise<string[] | null> {
  try {
    const token = (await read())?.find((x) => x.id === tokenID);
    return token ? (token.allow_cidrs ?? []) : null;
  } catch {
    return null;
  }
}

import { ApiError } from "../api";

export function notOffered(err: unknown): boolean {
  return err instanceof ApiError && [403, 404, 503].includes(err.status);
}

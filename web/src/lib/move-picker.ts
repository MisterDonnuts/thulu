import { ApiError } from "./api";

export function pendingTaskCount(err: unknown): number {
  if (!(err instanceof ApiError)) return 0;
  const body = err.body as { task_count?: number } | undefined;
  return Number(body?.task_count) || 0;
}

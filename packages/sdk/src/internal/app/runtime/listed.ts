import type { LogStore } from "@corbits-experimental/core-protocol";
import type { Door } from "../run/door.ts";

const PAGE = 100;

// A run that no other started; its first event says so.
async function isRoot(store: LogStore, runId: string): Promise<boolean> {
  const [first] = await store.read({ runId, limit: 1 });
  if (first?.kind !== "run.started") return false;
  return (first.data.labels?.["run.root"] ?? runId) === runId;
}

/** The runs that no other started, the one that moved last at the end, page by page, however many a store gives at once. */
export async function rootsIn(
  store: LogStore,
  query: Parameters<Door["list"]>[0],
  cursor?: string,
): Promise<string[]> {
  const page = await store.listRuns({
    limit: PAGE,
    ...query,
    ...(cursor === undefined ? {} : { cursor }),
  });
  if (page.runIds.length === 0) return [];
  const roots = await Promise.all(page.runIds.map((id) => isRoot(store, id)));
  const mine = page.runIds.filter((_, i) => roots[i]);
  const rest =
    page.cursor === undefined ? [] : await rootsIn(store, query, page.cursor);
  return [...new Set([...mine, ...rest])];
}

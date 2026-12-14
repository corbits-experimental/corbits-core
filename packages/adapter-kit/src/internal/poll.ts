import { setTimeout as sleep } from "node:timers/promises";

// For a store a push cannot wake (another process, another connection):
// re-reads with `list` every `everyMs` until it finds something or `waitMs`
// has passed (0 reads once). Aborting rejects.
export function pollUntil<T>(
  list: () => Promise<T[]> | T[],
  options: { readonly waitMs: number; readonly everyMs: number },
  signal?: AbortSignal,
): Promise<T[]> {
  const deadline = Date.now() + options.waitMs;
  const poll = async (): Promise<T[]> => {
    const found = await list();
    const left = deadline - Date.now();
    if (found.length > 0 || left <= 0) return found;
    await sleep(Math.min(options.everyMs, left), undefined, { signal });
    return poll();
  };
  return poll();
}

// `listen` for a store that cannot tell a listener
// of a change: it resolves every `everyMs`, as if something changed, and
// the node looks again with `waiting` or `abandoned`. Aborting rejects.
export function listenByPolling(
  everyMs: number,
): (signal: AbortSignal) => Promise<void> {
  return (signal) => sleep(everyMs, undefined, { signal });
}

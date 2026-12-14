import type { Schedule } from "@corbits-experimental/core-adapter-kit";

// Runs `fn` now and again `everyMs` after each run settles, so runs never
// overlap. `fn` reports its own failures; one that rejects is ignored and
// the next run is scheduled all the same. Disposing stops the schedule and
// waits for a run in progress.
export function poller(
  schedule: Schedule,
  fn: () => Promise<void>,
  everyMs: number,
): AsyncDisposable {
  let cancel: (() => void) | undefined;
  let running: Promise<void> = Promise.resolve();
  let stopped = false;
  const tick = (): void => {
    running = fn()
      .catch(() => {})
      .then(() => {
        if (!stopped) cancel = schedule(tick, everyMs);
      });
  };
  tick();
  return {
    async [Symbol.asyncDispose]() {
      stopped = true;
      cancel?.();
      await running;
    },
  };
}

// Runs `fn` after about `ms` and returns a cancel. Injected wherever an
// adapter or app waits, so a test can fire it without waiting on real time.
export type Schedule = (fn: () => void, ms: number) => () => void;

// setTimeout fires at once for a delay past 2^31-1 ms, so a longer one is
// capped there; whoever waits that long re-checks its clock when it fires.
const MAX_DELAY = 2 ** 31 - 1;

export const timeoutSchedule: Schedule = (fn, ms) => {
  const handle = setTimeout(fn, Math.min(Math.max(ms, 0), MAX_DELAY));
  return () => {
    clearTimeout(handle);
  };
};

// Runs `step` until it answers something other than "continue", without a
// promise chain per turn: a node's loop may turn for as long as it lives.
export function repeat<R>(step: () => Promise<R | "continue">): Promise<R> {
  return new Promise((resolve, reject) => {
    const next = (): void => {
      step().then((r) => (r === "continue" ? next() : resolve(r)), reject);
    };
    next();
  });
}

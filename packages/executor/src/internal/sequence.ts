// Runs async steps one after another, stopping at the first that returns
// false. Order matters here: each step appends to the log the next one reads.
export function sequence<T>(
  items: readonly T[],
  step: (item: T) => Promise<boolean>,
): Promise<boolean> {
  return items.reduce<Promise<boolean>>(
    (previous, item) => previous.then((ok) => (ok ? step(item) : false)),
    Promise.resolve(true),
  );
}

// Repeats an async step until it yields a result, without growing a promise
// chain per iteration (a run can poll for a long time).
export function repeat<R>(step: () => Promise<R | "continue">): Promise<R> {
  return new Promise((resolve, reject) => {
    const next = (): void => {
      step().then((r) => (r === "continue" ? next() : resolve(r)), reject);
    };
    next();
  });
}

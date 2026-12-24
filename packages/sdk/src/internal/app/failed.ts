import type { Failure } from "@corbits-experimental/core-protocol";

/** A failure with a code: what a tool or a workflow throws to say how it failed, and all that a run, a runtime or a hub throws. */
export class Failed extends Error {
  readonly code: string;
  readonly runId: string | undefined;
  /** Whether trying again may help; `undefined` where nobody said. A step with `retry` does not try again after `false`. */
  readonly retryable: boolean | undefined;
  /** How long to wait before that, at the least. */
  readonly retryAfterMs: number | undefined;

  /** What a log keeps of it, and an HTTP answer may hold. */
  toJSON(): Failure & { readonly code: string } {
    return asFailure(this);
  }

  constructor(failure: Failure, runId?: string) {
    super(failure.message);
    this.name = "Failed";
    this.code = failure.code ?? "failed";
    this.runId = runId;
    this.retryable = failure.retryable;
    this.retryAfterMs = failure.retryAfterMs;
  }
}

/** Whether `error` is a failure, of one of `codes` where any is given. */
export const isFailed = (error: unknown, ...codes: string[]): error is Failed =>
  error instanceof Failed && (codes.length === 0 || codes.includes(error.code));

/** What a log keeps of it. */
export const asFailure = (e: Failed): Failure & { readonly code: string } => ({
  code: e.code,
  message: e.message,
  ...(e.retryable === undefined ? {} : { retryable: e.retryable }),
  ...(e.retryAfterMs === undefined ? {} : { retryAfterMs: e.retryAfterMs }),
});

/** A `fetch` that says which hub it did not reach. */
export const reaching =
  (hub: string, over: Fetch = fetch): Fetch =>
  async (url, init) => {
    try {
      return await over(url, init);
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      const why = error instanceof Error ? error.message : String(error);
      const message = `the hub at ${hub} cannot be reached: ${why}`;
      throw new Failed({ code: "unreachable", message, retryable: true });
    }
  };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// What a node of the packages below refuses with holds the failure in `failure`.
const asFailed = (e: unknown, runId?: string): unknown => {
  const { failure, status } = (e ?? {}) as {
    failure?: Failure;
    status?: unknown;
  };
  if (!failure || e instanceof Failed) return e;
  // A hub that does not know the token says so by its status alone.
  const code = failure.code ?? (status === 401 ? "unauthorized" : undefined);
  return new Failed({ ...failure, ...(code ? { code } : {}) }, runId);
};

export async function heard<T>(answer: Promise<T>, runId?: string): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    throw asFailed(error, runId);
  }
}

async function* heardEach<T>(all: AsyncIterable<T>): AsyncGenerator<T> {
  try {
    yield* all;
  } catch (error) {
    throw asFailed(error);
  }
}

/** The same node, whose refusals are `Failed` like all others. */
export function speaking<T extends object>(node: T): T {
  return new Proxy(node, {
    get(target, key) {
      const held = Reflect.get(target, key) as unknown;
      if (typeof held !== "function") return held;
      return (...given: unknown[]): unknown => {
        const answer: unknown = Reflect.apply(held, target, given);
        if (answer instanceof Promise) return heard(answer);
        return typeof answer === "object" &&
          answer !== null &&
          Symbol.asyncIterator in answer
          ? heardEach(answer as AsyncIterable<unknown>)
          : answer;
      };
    },
  });
}

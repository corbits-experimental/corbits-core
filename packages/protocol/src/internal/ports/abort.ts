import type { Failure } from "../shapes/misc.ts";

// What `failure` and `failed` take: a Failure whose optional fields may be
// given as `undefined`, which they leave out.
type FailureFields = {
  [K in keyof Failure]: undefined extends Failure[K]
    ? Failure[K] | undefined
    : Failure[K];
};

// A Failure with only the fields given, so an optional field is absent
// rather than `undefined` and the value round-trips through JSON unchanged.
export function failure(fields: FailureFields): Failure {
  const { message, code, retryable, retryAfterMs } = fields;
  return {
    message,
    ...(code === undefined ? {} : { code }),
    ...(retryable === undefined ? {} : { retryable }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  };
}

// A driven op's failed result. Assignable to any PortResult, so an adapter
// writes `return failed({ code: "not-found", message: "no such tool" })`.
export function failed(fields: FailureFields): {
  ok: false;
  error: Failure;
} {
  return { ok: false, error: failure(fields) };
}

// What a driven op returns when its signal is aborted: a failed result,
// never a throw, so the executor records it as an outcome like any other.
export function aborted(): { ok: false; error: Failure } {
  return failed({ message: "aborted", code: "aborted" });
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

// For ports that are not driven (log store, lease, inbox, crypto): rejects
// with an AbortError if the signal is already aborted or fires before `body`
// settles; with no signal it only runs `body`. `body` may return its value
// directly; either way it runs synchronously up to its first await, so an
// in-memory adapter's check-then-write stays atomic.
export function abortable<T>(
  signal: AbortSignal | undefined,
  body: () => T | Promise<T>,
): Promise<T> {
  if (signal === undefined) return settled(body);
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    settled(body)
      .then(resolve, reject)
      .finally(() => {
        signal.removeEventListener("abort", onAbort);
      });
  });
}

// `body`'s value as a promise, and a throw as a rejection. A promise it
// returns is passed on as it is: another wrapper would cost a microtask, and
// the local runtime's tests see that change in ordering.
function settled<T>(body: () => T | Promise<T>): Promise<T> {
  try {
    return Promise.resolve(body());
  } catch (error) {
    return Promise.reject(error as Error);
  }
}

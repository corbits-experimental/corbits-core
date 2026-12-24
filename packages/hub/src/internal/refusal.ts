import {
  problemOf,
  UnsupportedFormat,
  type Failure,
  type Problem,
} from "@corbits-experimental/core-protocol";

// A refusal: `error` names its kind; `detail`, when there is one, says what
// to fix in the words a runtime of `@corbits-experimental/core` throws for
// the same mistake. An operation of the binding answers or throws one, and
// the call's codec encodes it; an operator route throws it, and the app's
// `onError` answers it as JSON.
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly body?: Problem,
  ) {
    super(body?.error);
  }
}

export function refusal(
  status: number,
  error: string,
  detail?: string,
): Refusal {
  return new Refusal(status, {
    error,
    ...(detail === undefined ? {} : { detail }),
  });
}

export const badRequest = (detail: string): Refusal =>
  refusal(400, "bad request", detail);

// A node procedure's refusal, as the HTTP binding answers it.
export function refused(failure: Failure): Refusal {
  const { status, body } = problemOf(failure);
  return new Refusal(status, body);
}

// The largest request body the hub reads as a value: an append of many
// events, each up to the size an event may be. A blob's bytes are no
// value, and are bounded by `maxBlobBytes` instead.
export const MAX_BODY_BYTES = 64 * 1024 * 1024;

export const tooLarge = (): Refusal =>
  refusal(
    413,
    "too large",
    `a request body is at most ${String(MAX_BODY_BYTES)} bytes`,
  );

// What a call or a request that threw is answered: its own refusal; 499
// with no body when a port rejected because the caller went away, since no
// one is there to answer; the typed refusal of a log in a format the hub
// does not read; and for anything else 500 without its message, which may
// carry details of the deployment and is told to `onError`.
export function refusalFor(
  ctx: { readonly onError: (error: unknown) => void },
  error: unknown,
): Refusal {
  if (error instanceof Refusal) return error;
  if (error instanceof Error && error.name === "AbortError") {
    return new Refusal(499);
  }
  if (error instanceof UnsupportedFormat) return refused(error.failure);
  ctx.onError(error);
  return refusal(500, "internal error");
}

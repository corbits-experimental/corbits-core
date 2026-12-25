import {
  aborted,
  BytesAbsent,
  failure,
  type Failure,
  type PortResult,
} from "@corbits-experimental/core-protocol";

// Carries an already-classified Failure out of request or stream code to the
// one place a driven op turns throws into results (`framed`).
export class Fault extends Error {
  readonly reason: Failure;
  constructor(reason: Failure) {
    super(reason.message);
    this.reason = reason;
  }
}

// A `Retry-After` header in milliseconds: delay-seconds or an HTTP date,
// measured from `now`. Undefined when absent or unreadable.
export function retryAfterMs(
  header: string | null,
  now: number = Date.now(),
): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

// Replaces every secret a message may quote (a provider echoing the key it
// was sent) so a Failure can be recorded.
function scrub(reason: Failure, secrets: readonly string[]): Failure {
  const message = secrets
    .filter((secret) => secret !== "")
    .reduce(
      (text, secret) => text.replaceAll(secret, "[redacted]"),
      reason.message,
    );
  return { ...reason, message };
}

export interface FrameOptions {
  // Values never to appear in a Failure's message.
  secrets?: readonly string[];
  // The Failure for a throw that is not a Fault, such as a body that failed
  // mid-read.
  unexpected(cause: unknown): Failure;
}

// Runs a driven op's body: an aborted signal (before or during) is the
// `aborted` Failure, a Fault is its reason, anything else `unexpected`, and
// every message is scrubbed of the secrets.
export async function framed<T>(
  signal: AbortSignal,
  options: FrameOptions,
  body: () => Promise<T>,
): Promise<PortResult<T>> {
  if (signal.aborted) return aborted();
  try {
    return { ok: true, output: await body() };
  } catch (cause) {
    if (signal.aborted) return aborted();
    if (cause instanceof BytesAbsent) {
      const { code, message } = cause;
      return { ok: false, error: failure({ code, message, retryable: false }) };
    }
    const reason =
      cause instanceof Fault ? cause.reason : options.unexpected(cause);
    return { ok: false, error: scrub(reason, options.secrets ?? []) };
  }
}

// The result of `work`, or `aborted` as soon as the signal aborts. The work
// keeps running after an abort (a sidecar still acks, a mail relay still
// delivers); only the caller stops waiting for it. Work that rejects before
// an abort rejects here too.
export function raceAbort<T>(
  signal: AbortSignal,
  work: Promise<PortResult<T>>,
): Promise<PortResult<T>> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      resolve(aborted());
    };
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    void work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

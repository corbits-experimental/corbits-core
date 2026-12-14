import {
  aborted,
  failed,
  type PortResult,
} from "@corbits-experimental/core-protocol";
import { retryAfterMs } from "./fault.ts";
import type { Fetch } from "./http.ts";

type Refused = ReturnType<typeof failed>;

// What a refusing status means for any op backed by a remote service
//. A 4xx other than a timeout or throttling will be
// refused again, so only those and a 5xx are retryable. `message` names the
// status only: the body of a failed response is not ours to log.
export function statusFailure(message: string, response: Response): Refused {
  const { status } = response;
  if (status === 429) {
    const after = retryAfterMs(response.headers.get("retry-after"));
    return failed({
      message,
      code: "rate-limited",
      retryable: true,
      retryAfterMs: after,
    });
  }
  if (status === 400 || status === 422) {
    return failed({ message, code: "invalid-request", retryable: false });
  }
  if (status === 401 || status === 403) {
    return failed({ message, code: "unauthorized", retryable: false });
  }
  return failed({
    message,
    code: "provider-error",
    retryable: status >= 500 || status === 408,
  });
}

// A readable answer that is not the shape the service documents.
export const unexpectedAnswer = (service: string): Refused =>
  failed({
    message: `${service} sent an unexpected answer`,
    code: "provider-error",
    retryable: false,
  });

export interface JsonCall {
  // Names the service in every Failure message, e.g. "vault".
  readonly service: string;
  readonly fetch: Fetch;
  readonly url: string;
  readonly init: RequestInit;
  // Codes for statuses the service gives a meaning of its own, such as a
  // 404 that is `not-found`; they win over `statusFailure`'s.
  readonly codes?: Readonly<Record<number, string>>;
}

// One request to a JSON API as a driven op makes it: an abort is `aborted`,
// a network failure a retryable `provider-error`, a refusal classified by
// status, and an unreadable body a `provider-error`. No message quotes the
// request, whose URL or headers may carry a credential.
export async function fetchJson(
  call: JsonCall,
  signal: AbortSignal,
): Promise<PortResult<unknown>> {
  const { service } = call;
  if (signal.aborted) return aborted();
  let response: Response;
  try {
    response = await call.fetch(call.url, { ...call.init, signal });
  } catch {
    if (signal.aborted) return aborted();
    return failed({
      message: `${service} unreachable`,
      code: "provider-error",
      retryable: true,
    });
  }
  if (!response.ok) {
    await response.body?.cancel();
    const message = `${service} answered ${String(response.status)}`;
    const code = call.codes?.[response.status];
    return code === undefined
      ? statusFailure(message, response)
      : failed({ message, code, retryable: false });
  }
  try {
    return { ok: true, output: (await response.json()) as unknown };
  } catch {
    if (signal.aborted) return aborted();
    return failed({
      message: `${service} sent an unreadable answer`,
      code: "provider-error",
      retryable: false,
    });
  }
}

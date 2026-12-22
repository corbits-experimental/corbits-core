// One HTTP request of a hub conversation (the `request` call of port
// `hub`), made and answered as the stepped runner judges calls: a success
// as `{status, body}`, a problem as a refusal by its code. A raw request
// (`raw: true`) answers every status as `{status, headers, body, text, code?}`, so a
// row can look at what the answer's text holds or lacks.

import { failureOf, type Problem } from "@corbits-experimental/core-protocol";
import type { Outcome } from "@corbits-experimental/core-protocol/conformance";
import type { Json } from "./testee.ts";
import { sha256Of, type HubConfig, type OpenHub } from "./target.ts";

export interface HubRequest {
  readonly as?: string | null;
  readonly token?: string;
  readonly present?: "sha256";
  readonly method: string;
  // A path, or its parts: literal text and values by turns, each value
  // encoded as one path segment.
  readonly path: string | readonly Json[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Json;
  readonly raw?: true;
  // The row's bytes sent chunked, stating no size.
  readonly chunked?: true;
  // Which hub process answers, of those `configure` opened (default 1).
  readonly via?: number;
}

// The hub's refusals the binding's table of node codes does not pair (the
// operator's `problemOf`), each its own code here: a hub in another
// language answers each of them with this status and `error` word.
const HUB_WORDS: Readonly<Record<string, string>> = {
  "401 unauthorized": "unauthorized",
  "403 forbidden": "forbidden",
  "403 not-this-executor": "not-this-executor",
  "404 no such blob": "no-such-blob",
  "404 no such view": "no-such-view",
  "404 unknown operation": "unknown-operation",
  "409 invalid transition": "invalid-transition",
  "409 lease lost": "lease-lost",
  "409 unfit": "unfit",
  "500 internal error": "internal-error",
};

const isProblem = (v: unknown): v is Problem =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as { error?: unknown }).error === "string";

// A problem's code: the node's own where the table pairs its status and
// word, the hub's where it does; any other pairing has no code.
export function codeOf(status: number, problem: Problem): string {
  const node = failureOf(status, problem).code;
  return node ?? HUB_WORDS[`${String(status)} ${problem.error}`] ?? "unpaired";
}

export const pathOf = (path: HubRequest["path"]): string =>
  typeof path === "string"
    ? path
    : path
        .map((part, i) =>
          i % 2 === 0 ? String(part) : encodeURIComponent(String(part)),
        )
        .join("");

const minted = (name: string): string => `${name}-token-0123456789abcdef`;

export const tokenOf = (config: HubConfig, name: string): string =>
  config.credentials[name]?.token ?? minted(name);

// The headers of an answer a row may look at, those the binding fixes.
const SHOWN = [
  "content-type",
  "content-length",
  "cache-control",
  "x-content-type-options",
  "corbits-blob-size",
] as const;

export function shownHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(
    SHOWN.flatMap((name) => {
      const value = headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  );
}

export function headersOf(
  config: HubConfig,
  req: HubRequest,
  bytes?: Uint8Array,
): Record<string, string> {
  const headers: Record<string, string> = { ...req.headers };
  const as = req.as === undefined ? "operator" : req.as;
  if (req.token !== undefined) {
    headers["authorization"] = `Bearer ${req.token}`;
  } else if (as !== null) {
    const token = tokenOf(config, as);
    const shown = req.present === "sha256" ? sha256Of(token) : token;
    headers["authorization"] = `Bearer ${shown}`;
  }
  if (bytes === undefined && req.body !== undefined) {
    headers["content-type"] ??= "application/json";
  }
  return headers;
}

const parsed = (text: string): Json => {
  if (text === "") return null;
  try {
    return JSON.parse(text) as Json;
  } catch {
    return text;
  }
};

export async function request(
  hub: OpenHub,
  config: HubConfig,
  req: HubRequest,
  bytes: Uint8Array | undefined,
  signal: AbortSignal,
): Promise<Outcome> {
  const body =
    bytes ?? (req.body === undefined ? undefined : JSON.stringify(req.body));
  const sent = req.chunked && body ? new Blob([body]).stream() : body;
  const base = hub.bases[(req.via ?? 1) - 1] ?? hub.base;
  const response = await hub.fetch(`${base}${pathOf(req.path)}`, {
    method: req.method,
    headers: headersOf(config, req, bytes),
    signal,
    ...(body === undefined ? {} : { body: sent }),
    ...(req.chunked ? { duplex: "half" } : {}),
  } as RequestInit);
  const text = await response.text();
  const { status } = response;
  const answer = parsed(text);
  const problem = status >= 400 && isProblem(answer) ? answer : undefined;
  const code = problem === undefined ? undefined : codeOf(status, problem);
  if (req.raw) {
    return {
      answer: {
        status,
        headers: shownHeaders(response.headers),
        body: answer,
        text,
        ...(code ? { code } : {}),
      },
    };
  }
  if (code !== undefined) return { refused: [code] };
  if (status >= 400) return { refused: ["no-problem"] };
  return { answer: { status, body: answer } };
}

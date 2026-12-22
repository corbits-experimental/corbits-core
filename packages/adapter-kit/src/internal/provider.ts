import {
  failure,
  type ContentBlock,
  type Failure,
  type Inference,
  type PortContext,
  type PortInput,
  type PortOutput,
} from "@corbits-experimental/core-protocol";
import { Fault, framed, retryAfterMs } from "./fault.ts";
import type { Fetch } from "./http.ts";
import { mediaData, type MediaData } from "./media.ts";
import { servedBy } from "./served.ts";
import { sseData } from "./sse.ts";

type Input = PortInput<"inference", "complete">;
type Output = PortOutput<"inference", "complete">;

// A fragment of text, of thinking or of a tool call as a model streams it,
// before its turn is whole; told apart by `type`, as the content blocks it
// becomes are. The union is open: a consumer ignores a `type` it does not
// know, so a kind added later breaks no display.
export type InferenceDelta =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  // `argumentsJson` is the next piece of the JSON text of the call's
  // arguments, "" on the delta that opens the call. No prefix need parse.
  // `id` and `name` ride on every delta so interleaved calls route without
  // per-call state on the consumer's side.
  | { type: "tool_call"; id: string; name: string; argumentsJson: string };

// Called with each delta of a reply as it arrives, with the context of the
// call it belongs to: how an application streams a reply to a person. The log
// records only the finished turn.
export type OnDelta = (delta: InferenceDelta, context: PortContext) => void;

// One response's event stream, fed a `data:` payload at a time.
export interface ProviderStream {
  // False once nothing more is to be read.
  push(data: string): boolean;
  // The answer, or undefined when the stream is not whole.
  output(): Output | undefined;
}

export interface ProviderCallOptions {
  // Starts every Failure message, such as "anthropic".
  provider: string;
  url: string;
  headers: Readonly<Record<string, string>>;
  // Values never to appear in a Failure's message, such as the API key.
  secrets: readonly string[];
  // Used when the input's source names no model.
  defaultModel: string;
  // Defaults to the global fetch.
  fetch?: Fetch | undefined;
  // The request body for one call, with the bytes of the media its turns
  // name; a throw of a Fault is that Failure.
  body(input: Input, model: string, media: MediaData): unknown;
  // A stream for one response, which calls `delta` with each fragment of
  // text, thinking or a tool call's arguments as it parses it.
  stream(model: string, delta: (delta: InferenceDelta) => void): ProviderStream;
  onDelta?: OnDelta | undefined;
}

const describe = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

type Json = Record<string, unknown>;

// A JSON value read as an object, or {} for anything else.
export const asObject = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};

// A JSON value read as a string, or "" for anything else.
export const asString = (value: unknown): string =>
  typeof value === "string" ? value : "";

// Tool-call arguments as a model streamed them. Arguments that do not parse
// to an object are kept raw, so the tools port can report the bad call back
// to the model.
export function parseArguments(json: string): Json {
  if (json.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(json);
    if (asObject(value) === value) return value as Json;
  } catch {
    // Kept raw below.
  }
  return { _raw: json };
}

// A readable stand-in for a block a provider has no input shape for, so the
// turn keeps its place and the model still sees what was there; media is
// named, not inlined.
export function blockMarker(block: ContentBlock): string {
  if ("source" in block && "mediaType" in block.source) {
    return `[${block.type} omitted (${block.source.mediaType}): not supported by this provider]`;
  }
  const { type, ...rest } = block;
  return `[${type}: ${JSON.stringify(rest)}]`;
}

// Context overflow arrives as an ordinary 400; only the code or the wording
// tells it apart from any other malformed request.
const OVERFLOW =
  /context_length_exceeded|context length|context window|too many tokens|maximum context|input is too long|prompt is too long/iu;
// The error types and codes Anthropic and OpenAI give these cases.
const RATE_LIMITED = new Set(["rate_limit_error", "rate_limit_exceeded"]);
const UNAUTHORIZED = new Set(
  "authentication_error permission_error invalid_api_key".split(" "),
);

// A provider's error, from an HTTP error body's `error` or (with no status)
// a mid-stream error event, `{ type?, code?, message? }`, mapped onto
// the failure codes (spec: failure.codes).
export function providerFailure(
  provider: string,
  status: number | undefined,
  error: Json,
  retryAfter: string | null = null,
): Failure {
  const where = status === undefined ? "stream error" : String(status);
  const [type, code] = [asString(error["type"]), asString(error["code"])];
  const what = asString(error["message"]) || code || type || "request failed";
  const message = `${provider} ${where}: ${what}`;
  const is = (kinds: Set<string>) => kinds.has(type) || kinds.has(code);
  if (status === 429 || is(RATE_LIMITED)) {
    const after = retryAfterMs(retryAfter);
    return failure({
      message,
      code: "rate-limited",
      retryable: true,
      retryAfterMs: after,
    });
  }
  if (status === 401 || status === 403 || is(UNAUTHORIZED)) {
    return failure({ message, code: "unauthorized", retryable: false });
  }
  const rejected =
    status === undefined ? type === "invalid_request_error" : status < 500;
  if (!rejected) {
    return failure({ message, code: "provider-error", retryable: true });
  }
  if ((status ?? 400) === 400 && OVERFLOW.test(`${code} ${message}`)) {
    return failure({ message, code: "context-overflow", retryable: false });
  }
  return failure({ message, code: "invalid-request", retryable: false });
}

// An error body is { error: { type, code?, message } }; a proxy's plain-text
// or HTML page becomes the message as it is.
async function httpFailure(
  provider: string,
  response: Response,
): Promise<Failure> {
  const body = await response.text().catch(() => "");
  let error: Json = { message: body.slice(0, 500) };
  try {
    const parsed = asObject(asObject(JSON.parse(body))["error"]);
    if (Object.keys(parsed).length > 0) error = parsed;
  } catch {
    // Not JSON.
  }
  const retryAfter = response.headers.get("retry-after");
  return providerFailure(provider, response.status, error, retryAfter);
}

// Bytes that break the wire protocol, which repeat on a retry of the same
// request.
export const malformed = (provider: string, message: string): Fault =>
  new Fault(
    failure({
      message: `${provider} stream: ${message}`,
      code: "provider-error",
      retryable: false,
    }),
  );

// The output naming the model its reply says answered, when another did.
function withServed(asked: Required<Input["source"]>, output: Output): Output {
  const { turn } = output;
  const answered = "model" in turn ? turn.model : undefined;
  const served = servedBy(asked, answered);
  return served === undefined ? output : { ...output, served };
}

// `inference.complete` for a provider that streams Server-Sent Events over
// one POST: the model default, the network and truncated-stream Failures,
// and the framing every such adapter shares. Anything unclassified is a body
// that failed mid-read, as a dropped connection does.
export function providerCall(
  options: ProviderCallOptions,
): Inference["complete"] {
  const { provider, url, headers, secrets, defaultModel } = options;
  const send = options.fetch ?? ((to, init) => globalThis.fetch(to, init));
  const providerError = (message: string): Failure =>
    failure({
      message: `${provider} ${message}`,
      code: "provider-error",
      retryable: true,
    });
  const frame = {
    secrets,
    unexpected: (cause: unknown) =>
      providerError(`stream failed: ${describe(cause)}`),
  };

  const { onDelta } = options;
  const run = async (
    input: Input,
    context: PortContext,
    signal: AbortSignal,
  ): Promise<Output> => {
    const model = input.source.model ?? defaultModel;
    const media = await mediaData(input.turns, context.bytes, signal);
    const body = JSON.stringify(options.body(input, model, media));
    const response = await send(url, {
      method: "POST",
      headers,
      body,
      signal,
    }).catch((cause: unknown) => {
      throw new Fault(providerError(`network error: ${describe(cause)}`));
    });
    if (!response.ok) throw new Fault(await httpFailure(provider, response));
    const stream = options.stream(model, (delta) => onDelta?.(delta, context));
    const events = sseData(response.body ?? new ReadableStream(), signal);
    for await (const data of events) {
      if (!stream.push(data)) break;
    }
    const output = stream.output();
    if (output === undefined) {
      throw new Fault(providerError("stream ended before the response did"));
    }
    return withServed({ sourceId: input.source.sourceId, model }, output);
  };

  return (input, context, signal) =>
    framed(signal, frame, () => run(input, context, signal));
}

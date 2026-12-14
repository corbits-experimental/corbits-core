import {
  cborCodec,
  CodecError,
  EXECUTOR_OPERATIONS,
  HEAD_LENGTH,
  headOff,
  jsonCodec,
  kindOf,
  prefixed,
  problemOf,
  UnsupportedFormat,
  type Answer,
  type Call,
  type Codec,
  type ExecutorOperation,
  type Handle,
  type Presented,
} from "@corbits-experimental/core-protocol";
import { bearer } from "./auth.ts";
import type { HubContext } from "./context.ts";
import {
  admitted,
  MAX_BODY_BYTES,
  Refusal,
  refusal,
  type App,
  type CallerOf,
} from "./http.ts";
import {
  BytesAnswer,
  unknownOperation,
  type Operations,
} from "./port-operations.ts";

// The codecs the hub speaks, by media type.
const CODECS: ReadonlyMap<string, Codec> = new Map(
  [jsonCodec, cborCodec].map((codec) => [codec.mediaType, codec]),
);

const OPERATIONS: ReadonlySet<string> = new Set(EXECUTOR_OPERATIONS);

const tooLarge = (): Refusal =>
  refusal(
    413,
    "too large",
    `a request body is at most ${String(MAX_BODY_BYTES)} bytes`,
  );

const answered = (codec: Codec, status: number, value: unknown): Answer =>
  value === undefined
    ? { status }
    : { status, mediaType: codec.mediaType, body: codec.encode(value) };

// What the call's operation answered, a refusal, a value, or a head and
// bytes, as an answer in the call's codec.
function answerOf(codec: Codec, result: unknown): Answer {
  if (result instanceof Refusal) {
    return answered(codec, result.status, result.body);
  }
  if (result instanceof BytesAnswer) {
    const { head, bytes } = result;
    return { ...answered(codec, 200, head), bytes };
  }
  return answered(codec, result === undefined ? 204 : 200, result);
}

// The hub's one entry: whatever transport carried the
// call, it is authenticated (401) and let in (403), named (404), read with
// the codec its media type names (415 with no body for one the hub does
// not speak), its body checked (413, 400), and made behind the door. A
// failure that may describe the deployment is told to `onError` and
// answered 500 without it.
export function bindingHandle(
  ctx: HubContext,
  callerOf: CallerOf,
  served: Operations,
): Handle {
  return async (call, presented, signal) => {
    const codec = CODECS.get(call.mediaType);
    const reply = (result: unknown): Answer =>
      answerOf(codec ?? jsonCodec, result);
    const admit = () => admitted(callerOf, presented, true);
    const caller = await admit();
    if (caller instanceof Refusal) return reply(caller);
    const operation = OPERATIONS.has(call.operation)
      ? served.get(call.operation as ExecutorOperation)
      : undefined;
    if (operation === undefined) return reply(unknownOperation(call.operation));
    if (codec === undefined && call.body.length > 0) return { status: 415 };
    if (call.body.length > MAX_BODY_BYTES) return reply(tooLarge());
    const bytesIn = kindOf(call.operation) === "bytes-in";
    if (bytesIn !== (call.bytes !== undefined)) {
      const detail = bytesIn
        ? `${call.operation} carries its bytes after its head`
        : `${call.operation} carries no bytes`;
      return reply(refusal(400, "bad request", detail));
    }
    try {
      const body =
        call.body.length === 0
          ? undefined
          : (codec ?? jsonCodec).decode(call.body);
      const req = operation.check(body);
      if (!req.ok) return reply(refusal(400, "bad request", req.detail));
      // The head checked, and the bytes after it, unread until the
      // operation reads them.
      const value =
        call.bytes === undefined
          ? req.value
          : { ...(req.value as object), bytes: call.bytes };
      return reply(await operation.call(value, signal, caller, admit));
    } catch (error) {
      return failed(ctx, error, reply);
    }
  };
}

function failed(
  ctx: HubContext,
  error: unknown,
  reply: (result: unknown) => Answer,
): Answer {
  if (error instanceof CodecError) {
    return reply(refusal(400, "bad request", error.message));
  }
  // A port that rejected because the caller went away has no one to answer.
  if (error instanceof Error && error.name === "AbortError") {
    return { status: 499 };
  }
  // A log in a format the hub does not read is its typed refusal
  //.
  if (error instanceof UnsupportedFormat) {
    const { status, body } = problemOf(error.failure);
    return reply(refusal(status, body.error, body.detail));
  }
  ctx.onError(error);
  return reply(refusal(500, "internal error"));
}

// The binding's paths on HTTP: `/ports/<port>/<op>` and `/work/<op>`, but
// `/work/directors`, an operator's.
const BINDING_PATH = /^\/(?:ports\/[^/]+|work)\/[^/]+$/u;

// The operation an HTTP path names: `/ports/log-store/append` is
// `log-store.append`, `/work/claim` is `work.claim`.
function operationAt(path: string): string {
  const parts = path.split("/").filter((part) => part !== "");
  return parts[0] === "ports"
    ? `${parts[1] ?? ""}.${parts[2] ?? ""}`
    : `work.${parts[1] ?? ""}`;
}

// The call an HTTP request carries: its body, or with `corbits-head-length`
// its head and the bytes after it, read as the operation reads them.
async function callOf(request: Request, path: string): Promise<Call> {
  const operation = request.method === "POST" ? operationAt(path) : "";
  const mediaType =
    request.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  const length = request.headers.get(HEAD_LENGTH);
  if (length === null || request.body === null) {
    const body = new Uint8Array(await request.arrayBuffer());
    return { operation, mediaType, body };
  }
  const { head, rest } = await headOff(request.body, Number(length));
  return { operation, mediaType, body: head, bytes: rest };
}

// The HTTP transport's node half: a POST to an
// operation's route is a call, its content type the codec's media type,
// its bearer token what was presented; the answer is the response. A call
// or answer with bytes carries its head and then its bytes as one body,
// `corbits-head-length` saying where the head ends.
async function httpCall(handle: Handle, request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  // Refused before it is read, so a body too large is never held; a
  // bytes call's head alone is held to the bound, its bytes to the size it
  // states.
  const length =
    request.headers.get(HEAD_LENGTH) ?? request.headers.get("content-length");
  const declared = Number(length ?? 0);
  if (!(declared <= MAX_BODY_BYTES)) {
    return Response.json(tooLarge().body, { status: 413 });
  }
  const call = await callOf(request, path);
  const token = bearer(request.headers.get("authorization"));
  const presented: Presented = token === undefined ? {} : { token };
  const { status, mediaType, body, bytes } = await handle(
    call,
    presented,
    request.signal,
  );
  if (bytes !== undefined && mediaType !== undefined && body !== undefined) {
    return new Response(prefixed(body, bytes), {
      status,
      headers: {
        "content-type": mediaType,
        [HEAD_LENGTH]: String(body.length),
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    });
  }
  return new Response(body ?? null, {
    status,
    ...(mediaType === undefined
      ? {}
      : { headers: { "content-type": mediaType } }),
  });
}

// The binding over HTTP, ahead of the operator routes' middleware: its
// calls are the handle's to judge.
export function bindingRoutes(app: App, handle: Handle): void {
  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (BINDING_PATH.test(path) && path !== "/work/directors") {
      return httpCall(handle, c.req.raw);
    }
    await next();
    return c.res;
  });
}

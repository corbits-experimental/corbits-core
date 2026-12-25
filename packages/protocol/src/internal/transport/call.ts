import { abortable } from "../ports/abort.ts";
import { cborCodec } from "../codec/cbor.ts";
import type { Codec } from "../codec/codec.ts";
import { jsonCodec } from "../codec/json.ts";
import type { Problem } from "../node/operator.ts";
import type { ByteStream } from "../ports/blobs.ts";
import type { ExecutorOperation } from "../ports/operations.ts";
import type { Answer, ClientTransport } from "./transport.ts";

// A node's refusal of a call: its status and, when it sent one, the
// problem it answered. Never the token or the body.
export class RemoteError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number,
    readonly problem?: Problem,
  ) {
    super(`${operation} answered ${String(status)}`);
    this.name = "RemoteError";
  }
}

// What a node answers, with 404, a get of a blob the run does not hold.
export const NO_SUCH_BLOB = "no such blob";

// What a node answers, with 409, a put for a run its blob store closed.
export const RUN_CLOSED = "run closed";

// What a node answers when the port call it was making rejected because
// the call went away.
const CLIENT_CLOSED = 499;

const CODECS: readonly Codec[] = [jsonCodec, cborCodec];

function problemOf(
  mediaType: string | undefined,
  body: Uint8Array | undefined,
): Problem | undefined {
  const codec = CODECS.find((c) => c.mediaType === mediaType);
  if (codec === undefined || body === undefined) return undefined;
  try {
    const value = codec.decode(body) as Partial<Problem>;
    return typeof value.error === "string" ? (value as Problem) : undefined;
  } catch {
    return undefined;
  }
}

export type Remote = (
  operation: ExecutorOperation,
  req: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;

// A call that may carry bytes either way: `bytes` after the request, and
// the answer's bytes after its value.
export type RemoteBytes = (
  operation: ExecutorOperation,
  req: unknown,
  bytes: ByteStream | undefined,
  signal?: AbortSignal,
) => Promise<{ value: unknown; bytes?: ByteStream }>;

type Answered = Awaited<ReturnType<RemoteBytes>>;

// What a node's answer says, decoded with the codec it names. A refusal
// rejects with a RemoteError, and a call the node saw go away as an abort
// here does.
function answered(
  operation: ExecutorOperation,
  { status, mediaType, body, bytes }: Answer,
): Answered {
  if (status === CLIENT_CLOSED) {
    throw new DOMException("the call was aborted", "AbortError");
  }
  if (status < 200 || status >= 300) {
    throw new RemoteError(operation, status, problemOf(mediaType, body));
  }
  const out = bytes === undefined ? {} : { bytes };
  if (body === undefined) return { value: undefined, ...out };
  const decoding = CODECS.find((c) => c.mediaType === mediaType);
  if (decoding === undefined) {
    throw new Error(
      `${operation} answered ${String(mediaType)}, no codec of this client`,
    );
  }
  return { value: decoding.decode(body), ...out };
}

// The answer as `answered` reads it. One it rejects has nobody to read its
// bytes, so they are let go.
async function read(
  operation: ExecutorOperation,
  answer: Answer,
): Promise<Answered> {
  try {
    return answered(operation, answer);
  } catch (error) {
    await answer.bytes?.cancel().catch(() => {});
    throw error;
  }
}

// One call: the request encoded, the answer decoded with the codec it
// names. A node refusing the call rejects with a RemoteError, and an abort,
// here or at the node, with an AbortError, as a port that is not driven by
// intents must.
export function bytesCaller(
  transport: ClientTransport,
  token: string,
  codec: Codec,
): RemoteBytes {
  return (operation, req, bytes, signal) => {
    // A call given up beforehand asks no transport, which would let them go.
    if (signal?.aborted) bytes?.cancel(signal.reason).catch(() => {});
    return abortable(signal, async () => {
      const answer = await transport.call(
        {
          operation,
          mediaType: codec.mediaType,
          body: codec.encode(req),
          ...(bytes === undefined ? {} : { bytes }),
        },
        token,
        signal,
      );
      return read(operation, answer);
    });
  };
}

// A call with no bytes either way.
export function caller(
  transport: ClientTransport,
  token: string,
  codec: Codec,
): Remote {
  const call = bytesCaller(transport, token, codec);
  return async (operation, req, signal) =>
    (await call(operation, req, undefined, signal)).value;
}

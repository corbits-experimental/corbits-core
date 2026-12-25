import { jsonCodec } from "../codec/json.ts";
import type { ExecutorIdentity } from "../node/operator.ts";
import type { BlobHead, PutBlobHead, PutBlobResult } from "../ports/blobs.ts";
import type { ExecutorOperation } from "../ports/operations.ts";
import { RunClosedError } from "../ports/run-closed.ts";
import {
  bytesCaller,
  caller,
  NO_SUCH_BLOB,
  RemoteError,
  RUN_CLOSED,
  type RemoteBytes,
} from "./call.ts";
import { checkedToken, parseEndpoint } from "./endpoint.ts";
import { createClientTransportHttp } from "./http.ts";
import type {
  ClientTransport,
  RemotePorts,
  RemotePortsOptions,
  TransportOptions,
} from "./transport.ts";
import { createClientTransportWebSocket } from "./websocket.ts";

// The transport an endpoint's scheme chooses: HTTP for http: and https:,
// WebSocket for ws: and wss:.
function transportFor(options: TransportOptions): ClientTransport {
  const { scheme } = parseEndpoint(options.endpoint) ?? { scheme: "" };
  if (scheme !== "ws" && scheme !== "wss") {
    return createClientTransportHttp(options);
  }
  const { fetch: _fetch, ...socket } = options;
  return createClientTransportWebSocket(socket);
}

// Whether a call failed because the node refused it so.
const refusedWith = (
  error: unknown,
  status: number,
  problem: string,
): boolean =>
  error instanceof RemoteError &&
  error.status === status &&
  error.problem?.error === problem;

// A blob's bytes travel raw beside the call's head, never in a codec
//: a put sends its head, the size if it knows it, then its
// bytes and is answered the name and size; a get is answered the content's size then the bytes asked for.
// A put the node refuses for a closed run rejects as a store's does, with
// `RunClosedError`.
function remoteBlobs(remote: RemoteBytes): RemotePorts["blobs"] {
  return {
    put: async ({ runId, size, bytes }, signal) => {
      const head: PutBlobHead = {
        runId,
        ...(size === undefined ? {} : { size }),
      };
      try {
        const { value } = await remote("blobs.put", head, bytes, signal);
        return value as PutBlobResult;
      } catch (error) {
        if (refusedWith(error, 409, RUN_CLOSED))
          throw new RunClosedError(runId);
        throw error;
      }
    },
    get: async (req, signal) => {
      try {
        const { value, bytes } = await remote(
          "blobs.get",
          req,
          undefined,
          signal,
        );
        const { size } = value as BlobHead;
        return { size, bytes: bytes ?? new Blob([]).stream() };
      } catch (error) {
        if (refusedWith(error, 404, NO_SUCH_BLOB)) return;
        throw error;
      }
    },
    stat: async (req, signal) => {
      const { value } = await remote("blobs.stat", req, undefined, signal);
      return (value as (number | null)[]).map((size) => size ?? undefined);
    },
  };
}

// The executor's operations over a transport: the
// one the endpoint's scheme chooses unless `transport` is given, JSON
// unless `codec` is. An endpoint the transport rule refuses throws here,
// before any call.
export function createRemotePorts(options: RemotePortsOptions): RemotePorts {
  const owned = options.transport === undefined;
  const transport = options.transport ?? transportFor(options);
  const codec = options.codec ?? jsonCodec;
  const token = checkedToken(options.token);
  const remote = caller(transport, token, codec);
  const typed =
    <Req, Res>(operation: ExecutorOperation) =>
    (req: Req, signal?: AbortSignal): Promise<Res> =>
      remote(operation, req, signal) as Promise<Res>;
  return {
    logStore: {
      append: typed("log-store.append"),
      read: typed("log-store.read"),
      head: typed("log-store.head"),
    },
    lease: {
      acquire: typed("lease.acquire"),
      renew: typed("lease.renew"),
      release: typed("lease.release"),
    },
    inbox: { pull: typed("inbox.pull"), ack: typed("inbox.ack") },
    blobs: remoteBlobs(bytesCaller(transport, token, codec)),
    work: {
      identity: (signal) =>
        remote("work.identity", {}, signal) as Promise<ExecutorIdentity>,
      claim: typed("work.claim"),
    },
    [Symbol.asyncDispose]: () =>
      owned ? transport[Symbol.asyncDispose]() : Promise.resolve(),
  };
}

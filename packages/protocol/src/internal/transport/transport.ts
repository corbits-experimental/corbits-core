import type { Codec } from "../codec/codec.ts";
import type {
  ClaimRequest,
  Claimed,
  ExecutorIdentity,
} from "../node/operator.ts";
import type { Blobs, ByteStream } from "../ports/blobs.ts";
import type { Inbox } from "../ports/inbox.ts";
import type { Lease } from "../ports/lease.ts";
import type { LogStore } from "../ports/log-store.ts";

// The transport: what carries a call of the binding from
// an executor to a node and its answer back. A call names its operation
// and its codec's media type and carries the encoded request; it carries
// the credential every time, since no transport keeps a session, and a
// node judges each call on its own.

// A call of a `bytes-in` operation (`blobs.put`) carries the blob's
// bytes after its body, which is then its head: what the bytes are, their
// size first. No codec ever holds them.
export interface Call {
  // An operation name (`log-store.append`); a node answers one it does
  // not carry 404.
  readonly operation: string;
  readonly mediaType: string;
  readonly body: Uint8Array;
  readonly bytes?: ByteStream;
}

// `mediaType` and `body` are absent for an answer with no body (a 204, a
// 415). A `bytes-out` operation's answer of 2xx (`blobs.get`) carries the
// bytes after its body, its head.
export interface Answer {
  readonly status: number;
  readonly mediaType?: string;
  readonly body?: Uint8Array;
  readonly bytes?: ByteStream;
}

// The executor's half: calls to one endpoint, the token sent with each.
// Aborting `signal` abandons the call, and the node stops waiting on it.
export interface ClientTransport extends AsyncDisposable {
  call(call: Call, token: string, signal?: AbortSignal): Promise<Answer>;
}

// What a caller presented with a call, which the node's `authenticate`
// reads: the bearer token, and for the operator API, which is HTTP alone,
// the request itself, whose signed body may be what proves who sent it
//.
export interface Presented {
  readonly token?: string;
  readonly request?: Request;
}

// The node's one entry: every transport hands it each call it receives.
export type Handle = (
  call: Call,
  presented: Presented,
  signal: AbortSignal,
) => Promise<Answer>;

// The node's half: it receives calls, by whatever means it serves, and
// hands each to `handle`; disposing what `serve` returned stops it.
export interface ServerTransport {
  serve(handle: Handle): AsyncDisposable;
}

// How a client reaches an endpoint.
export interface TransportOptions {
  readonly endpoint: string;
  // Sends the credential over plain http or ws to a host that is not
  // loopback: anyone on the path reads the token and can rewrite what the
  // node then seals as admitted.
  readonly insecure?: boolean;
  // PEM certificates trusted for the server's, in place of the platform's.
  readonly ca?: string;
  // `sha256/<base64>`: the SHA-256 of the server certificate's
  // SubjectPublicKeyInfo, checked after the certificate is validated.
  readonly pin?: string;
  // The global fetch unless given; a hub's `connect` gives its own, so an
  // HTTP endpoint names no socket.
  readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface RemotePortsOptions extends TransportOptions {
  // Sent with every call: an executor's token, or an operator's.
  readonly token: string;
  // How each request and answer is encoded; JSON unless given.
  readonly codec?: Codec;
  // Replaces the transport the endpoint's scheme chooses, made for the
  // same endpoint; disposing the ports does not dispose it.
  readonly transport?: ClientTransport;
}

// The executor's operations on a node: the executor side
// of each storage port, and `work`'s.
export interface RemotePorts extends AsyncDisposable {
  readonly logStore: Pick<LogStore, "append" | "read" | "head">;
  readonly lease: Pick<Lease, "acquire" | "renew" | "release">;
  readonly inbox: Pick<Inbox, "pull" | "ack">;
  readonly blobs: Pick<Blobs, "put" | "get" | "stat">;
  readonly work: {
    identity(signal?: AbortSignal): Promise<ExecutorIdentity>;
    claim(req: ClaimRequest, signal?: AbortSignal): Promise<Claimed>;
  };
}

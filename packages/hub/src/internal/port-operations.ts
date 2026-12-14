import {
  BlobSizeError,
  BlobTooLargeError,
  capped,
  NO_SUCH_BLOB,
  RUN_CLOSED,
  RunClosedError,
  type AppendRequest,
  type ExecutorOperation,
  type AppendResult,
  type Blobs,
  type ByteStream,
  type PutBlobHead,
  type PutBlobResult,
  type ReleaseRequest,
  type ReleaseResult,
} from "@corbits-experimental/core-protocol";
import type { HubContext } from "./context.ts";
import { afterAppend } from "./duties.ts";
import { door } from "./door.ts";
import { MAX_WAIT_MS, refusal, type Call, type Refusal } from "./http.ts";
import type { Check } from "./parse.ts";
import { PORT_BODIES as B } from "./parse.ts";

// An operation of the binding as the hub serves it: its body's check, and
// the call behind the door.
export interface ServedOperation {
  readonly check: Check<unknown>;
  readonly call: Call<unknown>;
}

export type Operations = Map<ExecutorOperation, ServedOperation>;

// Every event passes through here, so this is where the hub does what the
// events ask of a node: the duties they create. Stored events stand whatever those do: a failure is
// answered `owed`, and the appender leaves the run for a claim to redo.
async function append(
  ctx: HubContext,
  req: AppendRequest,
  signal: AbortSignal,
): Promise<AppendResult> {
  const result = await ctx.ports.logStore.append(req, signal);
  if (!result.ok || req.events.length === 0) return result;
  ctx.appends.notify(req.runId);
  try {
    // Work after answering, which no client can cancel.
    await afterAppend(ctx, req.runId, req.events);
    return result;
  } catch (error) {
    ctx.onError(error, req.runId);
    return { ...result, owed: true };
  }
}

// A release through the hub ends the hold a claim put on the run.
async function release(
  ctx: HubContext,
  req: ReleaseRequest,
  signal: AbortSignal,
): Promise<ReleaseResult> {
  const released = await ctx.ports.lease.release(req, signal);
  ctx.offers.release(req.runId);
  return released;
}

// The binding carries the executor's operations only: a
// node's own, such as `inbox.push` or `lease.holder`, is none of them, and
// a release that retires is `lease.retire`, the node's too. Each port
// operation passes the door.
export function portOperations(ctx: HubContext, served: Operations): void {
  const { logStore: store, lease, inbox, blobs } = ctx.ports;
  const on = <Req>(
    operation: ExecutorOperation,
    check: Check<Req>,
    call: Call<Req>,
  ): void => {
    served.set(operation, {
      check,
      call: door(ctx, operation, call) as Call<unknown>,
    });
  };
  on("log-store.append", B.append, (r, s) => append(ctx, r, s));
  on("log-store.read", B.read, (r, s) => store.read(r, s));
  on("log-store.head", B.head, (r, s) => store.head(r, s));
  on("lease.acquire", B.acquire, (r, s) => lease.acquire(r, s));
  on("lease.renew", B.renew, (r, s) => lease.renew(r, s));
  on("lease.release", B.release, (r, s) =>
    r.retire === true
      ? Promise.resolve(unknownOperation("lease.retire"))
      : release(ctx, r, s),
  );
  on("inbox.pull", B.pull, (r, s) =>
    inbox.pull(
      { ...r, waitMs: Math.min(r.waitMs ?? 0, MAX_WAIT_MS) },
      AbortSignal.any([s, ctx.closing]),
    ),
  );
  on("inbox.ack", B.ack, (r, s) => inbox.ack(r, s));
  blobOperations(on, blobs, ctx.maxBlobBytes);
}

// What a node's own operation, or any other name, answers: it is no
// remote operation, whoever calls.
export function unknownOperation(what: string): Refusal {
  return refusal(
    404,
    "unknown operation",
    `${what} is no operation of this binding: only an executor's operations are carried (rule op.binding.executor-only)`,
  );
}

type On = <Req>(
  operation: ExecutorOperation,
  check: Check<Req>,
  call: Call<Req>,
) => void;

// A bytes answer: its head, encoded as any answer is,
// then the blob's bytes, raw.
export class BytesAnswer {
  constructor(
    readonly head: unknown,
    readonly bytes: ByteStream,
  ) {}
}

// What a put is handed: its head, checked, and the bytes after it.
export type BytesCall = PutBlobHead & { readonly bytes: ByteStream };

// A put stating more than the node keeps in one blob, refused before any
// of its bytes is read.
export function tooLargeBlob(size: number, max: number): Refusal | undefined {
  if (size <= max) return undefined;
  const detail = `a blob is at most ${String(max)} bytes, and this put states ${String(size)}`;
  return refusal(413, "too large", detail);
}

// A put as the node takes it, over any transport: refused before any byte
// when it states more than `max`, and when it states nothing, its bytes cut
// off past `max` before the store sees them, so no store need know the
// maximum; refused too when its bytes were not the size it stated, and
// when the store closed the run (`run-closed`, as `problemOf` answers it).
export async function boundedPut(
  blobs: Blobs,
  { runId, size, bytes }: BytesCall,
  max: number,
  signal?: AbortSignal,
): Promise<PutBlobResult | Refusal> {
  const large = size === undefined ? undefined : tooLargeBlob(size, max);
  if (large !== undefined) return large;
  try {
    const put =
      size === undefined
        ? { runId, bytes: capped(bytes, max) }
        : { runId, size, bytes };
    return await blobs.put(put, signal);
  } catch (error) {
    if (error instanceof BlobTooLargeError) {
      return refusal(413, "too large", error.message);
    }
    if (error instanceof RunClosedError) {
      return refusal(409, RUN_CLOSED, error.message);
    }
    if (!(error instanceof BlobSizeError)) throw error;
    return refusal(400, "bad request", error.message);
  }
}

// Bytes raw beside each call's head. The node names what it
// is put, so a log never names content the store holds under another name.
function blobOperations(on: On, blobs: Blobs, maxBlobBytes: number): void {
  on("blobs.put", B.putBlob, (head, s) =>
    boundedPut(blobs, head as BytesCall, maxBlobBytes, s),
  );
  on("blobs.get", B.getBlob, async (r, s) => {
    const held = await blobs.get(r, s);
    if (held === undefined) {
      return refusal(
        404,
        NO_SUCH_BLOB,
        `run ${r.runId} holds no blob ${r.blob}`,
      );
    }
    return new BytesAnswer({ size: held.size }, held.bytes);
  });
  on("blobs.stat", B.statBlobs, async (r, s) =>
    (await blobs.stat(r, s)).map((size) => size ?? null),
  );
}

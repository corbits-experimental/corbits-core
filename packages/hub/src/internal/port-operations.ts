import {
  AckRequest,
  AcquireRequest,
  BlobSizeError,
  BlobTooLargeError,
  capped,
  GetBlobRequest,
  HeadRequest,
  NO_SUCH_BLOB,
  PullRequest,
  PutBlobHead,
  ReadRequest,
  ReleaseRequest,
  RenewRequest,
  RUN_CLOSED,
  RunClosedError,
  StatBlobsRequest,
  type AppendRequest,
  type ExecutorOperation,
  type AppendResult,
  type Blobs,
  type ByteStream,
  type PutBlobResult,
  type ReleaseResult,
  type RunId,
} from "@corbits-experimental/core-protocol";
import type { HubContext } from "./context.ts";
import { afterAppend } from "./duties.ts";
import { door } from "./door.ts";
import { MAX_WAIT_MS, type Call } from "./http.ts";
import { asAppend, checker, type Check } from "./parse.ts";
import { badRequest, refusal, type Refusal } from "./refusal.ts";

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
  on("log-store.append", asAppend, (r, s) => append(ctx, r, s));
  on("log-store.read", checker(ReadRequest), (r, s) => store.read(r, s));
  on("log-store.head", checker(HeadRequest), (r, s) => store.head(r, s));
  on("lease.acquire", checker(AcquireRequest), (r, s) => lease.acquire(r, s));
  on("lease.renew", checker(RenewRequest), (r, s) => lease.renew(r, s));
  on("lease.release", checker(ReleaseRequest), (r, s) =>
    r.retire === true
      ? Promise.resolve(unknownOperation("lease.retire"))
      : release(ctx, r, s),
  );
  on("inbox.pull", checker(PullRequest), (r, s) =>
    inbox.pull(
      { ...r, waitMs: Math.min(r.waitMs ?? 0, MAX_WAIT_MS) },
      AbortSignal.any([s, ctx.closing]),
    ),
  );
  on("inbox.ack", checker(AckRequest), (r, s) => inbox.ack(r, s));
  // Bytes raw beside each call's head. The node names what it is put, so a
  // log never names content the store holds under another name.
  on("blobs.put", checker(PutBlobHead), (head, s) =>
    boundedPut(blobs, head as BytesCall, ctx.maxBlobBytes, s),
  );
  on("blobs.get", checker(GetBlobRequest), async (r, s) => {
    const held = await blobs.get(r, s);
    if (held !== undefined)
      return new BytesAnswer(
        { size: held.size },
        toldBytes(ctx, r.runId, held.bytes, s),
      );
    throw refusal(404, NO_SUCH_BLOB, `run ${r.runId} holds no blob ${r.blob}`);
  });
  on("blobs.stat", checker(StatBlobsRequest), async (r, s) =>
    (await blobs.stat(r, s)).map((size) => size ?? null),
  );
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

// A bytes answer: its head, encoded as any answer is,
// then the blob's bytes, raw.
export class BytesAnswer {
  constructor(
    readonly head: unknown,
    readonly bytes: ByteStream,
  ) {}
}

// A run's bytes as the store reads them out. An answer whose bytes fail
// midway does not say why, so `onError` is told, unless the caller left.
export function toldBytes(
  ctx: HubContext,
  runId: RunId,
  bytes: ByteStream,
  signal: AbortSignal,
): ByteStream {
  const reader = bytes.getReader();
  return new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        const { done, value } = await reader.read().catch((error: unknown) => {
          if (!signal.aborted) ctx.onError(error, runId);
          throw error;
        });
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}

// What a put is handed: its head, checked, and the bytes after it.
export type BytesCall = PutBlobHead & { readonly bytes: ByteStream };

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
): Promise<PutBlobResult> {
  if (size !== undefined && size > max) {
    throw refusal(
      413,
      "too large",
      `a blob is at most ${String(max)} bytes, and this put states ${String(size)}`,
    );
  }
  try {
    const put =
      size === undefined
        ? { runId, bytes: capped(bytes, max) }
        : { runId, size, bytes };
    return await blobs.put(put, signal);
  } catch (error) {
    if (error instanceof BlobTooLargeError) {
      throw refusal(413, "too large", error.message);
    }
    if (error instanceof RunClosedError) {
      throw refusal(409, RUN_CLOSED, error.message);
    }
    if (!(error instanceof BlobSizeError)) throw error;
    throw badRequest(error.message);
  }
}

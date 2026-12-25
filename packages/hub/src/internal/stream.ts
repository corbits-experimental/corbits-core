import {
  followEvents,
  isTerminal,
  type RunId,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { elapsedMs } from "./ambient.ts";
import type { HubContext } from "./context.ts";

// A comment line this often keeps idle connections and proxies open.
const KEEPALIVE_MS = 15_000;
const PAGE = 100;

// Writes one server-sent event frame, or a comment.
export type Write = (text: string) => void;

export function frame(id: string, event: string, data: unknown): string {
  return `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// Whether a stream quiet since `since` writes a keepalive at `now`, and
// when, if it stays quiet, it next must (`at`).
export function keepalive(
  since: number,
  now: number,
): { readonly due: boolean; readonly at: number } {
  const due = now - since >= KEEPALIVE_MS;
  return { due, at: (due ? now : since) + KEEPALIVE_MS };
}

// Waits on `wait`, first writing a keepalive when the stream has been quiet
// that long (`keepalive`). `wrote` marks a frame written.
export function quiet(write: Write): {
  wrote(): void;
  wait(next: () => Promise<void>): Promise<void>;
} {
  let since = elapsedMs();
  return {
    wrote: () => {
      since = elapsedMs();
    },
    wait: async (next) => {
      if (keepalive(since, elapsedMs()).due) {
        write(": keepalive\n\n");
        since = elapsedMs();
      }
      await next();
    },
  };
}

// A `text/event-stream` answer whose body `produce` writes until it resolves,
// the client goes away, or the hub is disposed. The body does not say that
// `produce` failed, so `onError` is told why, with the run's id where the
// stream is one run's.
export function sse(
  ctx: HubContext,
  signal: AbortSignal,
  produce: (write: Write, stop: AbortSignal) => Promise<void>,
  runId?: RunId,
): Response {
  const cancelled = new AbortController();
  const stop = AbortSignal.any([signal, cancelled.signal, ctx.closing]);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      const write = (text: string): void => {
        if (!stop.aborted) controller.enqueue(encoder.encode(text));
      };
      // A stream its client left or cancelled has no one to close it for;
      // one the hub's dispose stopped is closed so its reader sees the end.
      const close = (): void => {
        if (!signal.aborted && !cancelled.signal.aborted) controller.close();
      };
      void produce(write, stop).then(close, (error: unknown) => {
        const left = stop.aborted;
        close();
        if (!left) ctx.onError(error, runId);
      });
    },
    cancel: () => {
      cancelled.abort();
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    },
  });
}

// The run's events as `followEvents` yields them, each an `event` frame,
// and a `head` frame each time it has read every event appended so far and
// before it ends: a reader that folds up to each `head` only ever sees a
// state the run was in, never half a batch.
async function pump(
  ctx: HubContext,
  run: { runId: RunId; from: number },
  write: Write,
  stop: AbortSignal,
): Promise<void> {
  const { runId, from } = run;
  let last = from - 1;
  let marked: number | undefined;
  const head = (): void => {
    if (marked === last) return;
    write(frame(String(last), "head", last));
    marked = last;
  };
  const idle = quiet(write);
  const wait = (): Promise<void> => {
    head();
    return idle.wait(() => ctx.appends.wait(runId, stop));
  };
  const req = { runId, fromSeq: from, limit: PAGE };
  for await (const event of followEvents(ctx.reader, req, wait, stop)) {
    write(frame(String(event.seq), "event", event));
    last = event.seq;
    idle.wrote();
  }
  if (!stop.aborted) head();
}

// The run's events from `from`, live after catch-up, until the
// run ends or the client goes away. A run that ended before `from` streams
// its head and ends.
export function eventStream(
  ctx: HubContext,
  run: { runId: RunId; state: RunState; from: number },
  signal: AbortSignal,
): Response {
  const { runId, state, from } = run;
  const over = isTerminal(state) && from > state.head;
  const produce = (write: Write, stop: AbortSignal): Promise<void> => {
    if (!over) return pump(ctx, run, write, stop);
    write(frame(String(state.head), "head", state.head));
    return Promise.resolve();
  };
  return sse(ctx, signal, produce, runId);
}

import { checkFormat } from "../events/envelope.ts";
import type { Event } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import type { LogReader } from "../blobs/filled-log.ts";
import { TERMINAL_KINDS } from "../projections/terminal.ts";

type Step<T> = Promise<IteratorResult<T, undefined> | "continue">;

// Steps until one settles without a promise chain per step, so a run
// followed for hours holds no more than one.
function repeat<T>(step: () => Step<T>): Promise<IteratorResult<T, undefined>> {
  return new Promise((resolve, reject) => {
    const next = (): void => {
      step().then((r) => (r === "continue" ? next() : resolve(r)), reject);
    };
    next();
  });
}

// A run's events from `fromSeq` (default 1), then each as it is appended,
// until its terminal event or `signal`; outcomes logged
// after the terminal event are not yielded. When it has read everything it
// calls `wait`, which resolves on the node's next append to the run (or on
// a poll, or on `signal`), and reads again. `wait` is armed before the head
// is checked, so an append between the two is never missed. `signal` is
// checked between reads, so it ends the iteration rather than failing it.
// An event of a format this reader does not know fails it with
// `UnsupportedFormat`.
export function followEvents(
  logStore: LogReader,
  req: { runId: RunId; fromSeq?: number; limit?: number },
  wait: () => Promise<void>,
  signal?: AbortSignal,
): AsyncIterable<Event> {
  const { runId, limit } = req;
  const page = limit === undefined ? {} : { limit };
  let fromSeq = req.fromSeq ?? 1;
  let buffered: Event[] = [];
  let ended = false;
  // One event, or one read, or one wait when there was nothing to read.
  const step = async (): Step<Event> => {
    if (ended || signal?.aborted === true)
      return { value: undefined, done: true };
    const event = buffered.shift();
    if (event !== undefined) {
      checkFormat(event);
      ended = TERMINAL_KINDS.has(event.kind);
      fromSeq = event.seq + 1;
      return { value: event, done: false };
    }
    buffered = await logStore.read({ runId, fromSeq, ...page });
    if (buffered.length > 0) return "continue";
    const woken = wait();
    if ((await logStore.head({ runId })) < fromSeq) await woken;
    return "continue";
  };
  return { [Symbol.asyncIterator]: () => ({ next: () => repeat(step) }) };
}

import {
  isSettled,
  TERMINAL_KINDS,
  type Event,
  type RunReport,
  type RunsPage,
  type ServedState,
} from "@corbits-experimental/core-protocol";
import { reconnecting, type Frame, type Open } from "./sse.ts";

type Report = RunReport<ServedState>;

// The statuses of a run that has ended.
export const ENDED: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

export interface Follow {
  readonly from?: number;
  readonly signal?: AbortSignal;
}

// What following a run needs of the client: its stream opened from a seq
// or after a `Last-Event-ID`, and its report.
export interface Observed {
  readonly open: (runId: string, from: number | undefined) => Open;
  readonly state: (runId: string) => Promise<Report>;
}

// The run's frames from `from`, reconnecting until it has ended: a stream
// that ends cleanly before its terminal event is over only if the run has
// ended, which the hub's own end for a run that ended before `from` is.
async function* framesOf(
  observed: Observed,
  runId: string,
  { from, signal }: Follow,
  ended: () => boolean,
): AsyncGenerator<Frame> {
  const over = async (): Promise<boolean> =>
    ended() || ENDED.has((await observed.state(runId)).status);
  yield* reconnecting(observed.open(runId, from), over, signal);
}

// The run's events, ending at its terminal event.
export async function* events(
  observed: Observed,
  runId: string,
  follow: Follow,
): AsyncGenerator<Event> {
  for await (const frame of framesOf(observed, runId, follow, () => false)) {
    if (frame.event !== "event") continue;
    const event = JSON.parse(frame.data) as Event;
    yield event;
    if (TERMINAL_KINDS.has(event.kind)) return;
  }
}

// The run's events grouped as the hub's `head` frames mark them: each
// batch ends at a seq the log reached, never inside one append.
async function* batches(
  observed: Observed,
  runId: string,
  follow: Follow,
): AsyncGenerator<Event[]> {
  let batch: Event[] = [];
  let ended = false;
  for await (const frame of framesOf(observed, runId, follow, () => ended)) {
    if (frame.event === "event") {
      const event = JSON.parse(frame.data) as Event;
      ended ||= TERMINAL_KINDS.has(event.kind);
      batch.push(event);
    } else if (frame.event === "head" && batch.length > 0) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) yield batch;
}

// The run's report now, then after each batch its log takes, until it ends.
async function* reports(
  observed: Observed,
  runId: string,
  { signal }: Follow,
): AsyncGenerator<Report> {
  const first = await observed.state(runId);
  yield first;
  if (ENDED.has(first.status)) return;
  const follow = { from: first.state.head + 1, ...(signal ? { signal } : {}) };
  for await (const _ of batches(observed, runId, follow))
    yield await observed.state(runId);
}

// `HubClient.run`: the first report that is settled. A run waiting on its
// children moves in their logs, not its own, so it is looked at again each
// second.
export async function settled(
  observed: Observed,
  runId: string,
  signal?: AbortSignal,
): Promise<Report> {
  signal?.throwIfAborted();
  const following = AbortSignal.any([
    AbortSignal.timeout(1_000),
    ...(signal ? [signal] : []),
  ]);
  for await (const report of reports(observed, runId, { signal: following })) {
    if (isSettled(report)) return report;
  }
  return settled(observed, runId, signal);
}

// Each page of runs the feed sends, from `after` on, for as long as it is
// followed.
export async function* pages(
  open: Open,
  signal?: AbortSignal,
): AsyncGenerator<RunsPage> {
  for await (const frame of reconnecting(open, () => false, signal)) {
    if (frame.event === "runs") yield JSON.parse(frame.data) as RunsPage;
  }
}

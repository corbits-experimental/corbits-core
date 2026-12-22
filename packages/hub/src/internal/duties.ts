import {
  serveDuties,
  settleUnserved,
  TERMINAL_KINDS,
  timerInput,
  type EventKind,
  type NewEvent,
  type NodeDuties,
  type RunId,
  type RunState,
  type UnservedListed,
  type UnservedLook,
} from "@corbits-experimental/core-protocol";
import type { HubContext } from "./context.ts";

// The hub doing its node's duties: what a run's state
// owes, `nodeDuties`, served from the run's folded state, each timed input
// queued in its inbox with `notBefore`, so no one has to look for due
// timers. Starting a child wakes no stream: a stream opens only on a run
// that already has a log.

// Everything a run's state owes, done again. A claim does this for a run
// left unfinished (./work.ts), and the start route for a run it started;
// each is idempotent.
export function serve(
  ctx: HubContext,
  run: RunState,
  signal?: AbortSignal,
): Promise<NodeDuties> {
  return serveDuties(run, { ...ctx, state: ctx.states.state }, signal);
}

// The kinds after which a run owes something it did not before: the fast
// path, so an append of anything else reads no state.
const DUTY_KINDS: ReadonlySet<EventKind> = new Set<EventKind>([
  "child.spawned",
  "child.cancelRequested",
  "message.sent",
  "timer.set",
  ...TERMINAL_KINDS,
]);

// The firings of the timers a batch cleared. Its state cannot say which
// were queued, so only the batch names them.
function clearedFirings(events: readonly NewEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "timer.cleared"
      ? [timerInput(event.data.timerId).data.inputId]
      : [],
  );
}

// After an accepted append: the firings of the timers it cleared taken
// back, before the duties push a timer set again in the same batch; then
// the run's duties when the batch holds a kind that makes one.
export async function afterAppend(
  ctx: HubContext,
  runId: RunId,
  events: readonly NewEvent[],
  signal?: AbortSignal,
): Promise<void> {
  const inputIds = clearedFirings(events);
  if (inputIds.length > 0) {
    await ctx.ports.inbox.ack({ runId, inputIds }, signal);
  }
  if (!events.some((event) => DUTY_KINDS.has(event.kind))) return;
  await serve(ctx, await ctx.states.state(runId, signal), signal);
}

// A run's wait for an executor settled by the hub as its node: a run
// nobody serves is looked at by claims that cannot take it, and by the
// cancel, erase and delete routes that name it, and only they can end its
// wait. Its end is served as any append's is.
export function settle(
  ctx: HubContext,
  state: RunState,
  listed: UnservedListed | undefined,
  signal?: AbortSignal,
): Promise<UnservedLook> {
  const runId = state.status.runId ?? "";
  const ended = async (events: readonly NewEvent[]): Promise<void> => {
    ctx.appends.notify(runId);
    await afterAppend(ctx, runId, events, signal);
  };
  return settleUnserved(
    { ...ctx, state: ctx.states.state },
    state,
    listed,
    ended,
    signal,
  );
}

export interface Candidate extends UnservedListed {
  readonly runId: RunId;
}

// The runs that have something to do: an input deliverable now,
// a timer's firing included, or a lease left unfinished or run out, with
// what the stores said of each.
export async function candidates(
  ctx: HubContext,
  limit: number,
  signal: AbortSignal,
): Promise<{ runs: Candidate[]; more: boolean }> {
  const { inbox, lease } = ctx.ports;
  const [waiting, abandoned] = await Promise.all([
    inbox.waiting({ limit }, signal),
    lease.abandoned({ limit }, signal),
  ]);
  const runs = new Map<RunId, Candidate>();
  for (const row of abandoned) {
    runs.set(row.runId, { runId: row.runId, abandoned: row });
  }
  for (const row of waiting) {
    runs.set(row.runId, {
      ...runs.get(row.runId),
      runId: row.runId,
      waiting: row,
    });
  }
  const more = waiting.length === limit || abandoned.length === limit;
  return { runs: [...runs.values()], more };
}

// The named run's wait settled, by a route that may
// end it: the run stands whatever the settling does, and a later look
// settles it again.
export async function settled(
  ctx: HubContext,
  runId: RunId,
  signal: AbortSignal,
): Promise<void> {
  try {
    await settle(ctx, await ctx.states.state(runId, signal), undefined, signal);
  } catch (error) {
    ctx.onError(error, runId);
  }
}

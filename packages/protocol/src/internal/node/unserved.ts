import { valueEntries } from "../events/positions.ts";
import type { NewEvent, NewInput } from "../events/schema.ts";
import { refusedInput } from "../modules/serve.ts";
import type { RunState } from "../projections/run-state.ts";
import { isTerminal } from "../projections/terminal.ts";
import { isUnrecorded } from "../transition/timer.ts";

// What a node saw of a run's wait for an executor:
// whether its lease is held; how long ago it was abandoned
// (`Lease.abandoned`); how long its oldest deliverable input has waited
// (`Inbox.waiting`), once the node has taken back the stale ones when it
// pulled them; and the inputs deliverable now, when it pulled them.
export interface UnservedSeen {
  readonly held: boolean;
  readonly abandoned?: { readonly waitedMs: number };
  readonly waiting?: { readonly waitedMs: number };
  readonly inputs?: readonly NewInput[];
}

// An event the node appends to settle a run, without the envelope it
// stamps: a cancel as it was pulled, the run's end, or a refusal.
export type UnservedEvent = Pick<NewEvent, "kind" | "data"> &
  Partial<Pick<NewEvent, "blobs">>;

// What a node does to a run whose work no executor took in time: the
// events it appends at the run's head, in order, and the inputs it then
// acks.
export interface UnservedVerdict {
  readonly append: readonly UnservedEvent[];
  readonly ack: readonly string[];
}

// The bound a queued cancel waits under on a run that gives no
// `scheduleToStartMs`, so every run can be ended, and
// then erased. Far past an executor's own pickup, which a held claim or a
// lingering pull answers within milliseconds of the push and a worker's
// listen loop within a second, so a live pool takes the cancel itself and
// the node's end is for a pool with no worker; yet short enough that a
// caller erasing the run waits seconds, not the lease TTL a dead holder
// already costs on top of it.
export const CANCEL_SCHEDULE_TO_START_MS = 5_000;

// The bound on the run's every wait for an executor: its own, or, with
// none, the cancel's once one is queued.
function boundOf(
  state: RunState,
  inputs: readonly NewInput[] | undefined,
): number | undefined {
  const { scheduleToStartMs } = state.status;
  if (scheduleToStartMs !== undefined) return scheduleToStartMs;
  const cancelled = inputs?.some(
    (input) => input.kind === "input.cancel" && !isUnrecorded(state, input),
  );
  return cancelled === true ? CANCEL_SCHEDULE_TO_START_MS : undefined;
}

// The inputs pulled that stand for something the run has yet to take,
// leaving out redeliveries and stale firings, which no executor records.
export function pendingInputs(
  state: RunState,
  inputs: readonly NewInput[],
): NewInput[] {
  return inputs.filter((input) => !isUnrecorded(state, input));
}

// How long the run's work has waited for an executor, or undefined when it
// has none. Work is a start undecided or an intent in flight, under no
// lease, since the lease was abandoned; or an input deliverable, since it
// was. A lease abandoned with nothing pending is no work: a worker killed
// while idle leaves a run that waits on nobody. Nor is a stale firing.
function waitedMs(state: RunState, seen: UnservedSeen): number | undefined {
  if (seen.held) return undefined;
  const waits: number[] = [];
  const unled =
    !isTerminal(state) && (state.head === 1 || state.inFlight.length > 0);
  if (unled && seen.abandoned !== undefined) {
    waits.push(seen.abandoned.waitedMs);
  }
  const queued =
    seen.inputs === undefined || pendingInputs(state, seen.inputs).length > 0;
  if (queued && seen.waiting !== undefined) waits.push(seen.waiting.waitedMs);
  return waits.length === 0 ? undefined : Math.max(...waits);
}

// How long until the run's work will have waited out its bound: zero or
// less once it has, undefined when it has no work or no bound. Read before
// the node holds the lease, with `inputs` not yet pulled, it may count a
// stale firing as work, and knows no cancel's bound; the node judges again
// once it has pulled them.
export function unservedDueInMs(
  state: RunState,
  seen: UnservedSeen,
): number | undefined {
  const bound = boundOf(state, seen.inputs);
  const waited = waitedMs(state, seen);
  if (bound === undefined || waited === undefined) return undefined;
  return bound - waited;
}

// The node's failure of a run whose work waited out its bound. A log of
// `run.started` alone says nothing ran, so the run may be started again
// elsewhere as it was; any later event says an executor took it, and an
// intent it issued may have acted without its outcome recorded.
function exceeded(state: RunState, bound: number): UnservedEvent {
  const { runId = "" } = state.status;
  const message = `no executor took up run ${runId}'s work within ${String(bound)} ms`;
  const code =
    state.head === 1 ? "schedule-to-start-exceeded" : "unserved-after-start";
  return {
    kind: "run.failed",
    data: { error: { code, message } },
  } as UnservedEvent;
}

// What a node settling a run appends and acks (vectors:
// conformance/duties/unserved.jsonl). Nothing while the lease is held. The
// stale inputs pulled are acked unrecorded. Once work has waited past the
// bound, a live run ends: cancelled, after the cancel that was queued, when
// one was, else failed `schedule-to-start-exceeded` when its log is
// `run.started` alone and `unserved-after-start` otherwise; every other
// input pulled but a timer's firing is refused `run-ended`, and all are
// acked. An ended run's inputs are refused so too.
export function unservedVerdict(
  state: RunState,
  seen: UnservedSeen,
): UnservedVerdict {
  if (seen.held) return { append: [], ack: [] };
  const inputs = seen.inputs ?? [];
  const taken = pendingInputs(state, inputs);
  const stale = inputs.filter((input) => !taken.includes(input));
  const due = unservedDueInMs(state, seen);
  const bound = boundOf(state, inputs);
  if (due === undefined || due > 0 || bound === undefined) {
    return { append: [], ack: stale.map(({ data }) => data.inputId) };
  }
  const ended = isTerminal(state);
  const cancel = ended
    ? undefined
    : taken.find((input) => input.kind === "input.cancel");
  const end: UnservedEvent[] = [];
  if (cancel !== undefined) {
    end.push(cancel as UnservedEvent, { kind: "run.cancelled", data: {} });
  } else if (!ended) end.push(exceeded(state, bound));
  const message = `run ${state.status.runId ?? ""} has ended`;
  // A firing is the node's own input, never refused (§3.2): once the run
  // has ended it is stale, acked with nothing recorded.
  const refused = taken
    .filter((input) => input !== cancel && input.kind !== "input.timer")
    .map((input) => refusedInput(input, { code: "run-ended", message }));
  return {
    append: [...end, ...(refused as UnservedEvent[])],
    ack: inputs.map(({ data }) => data.inputId),
  };
}

// The blobs the inputs `verdict` refuses had spilled, each named once: a
// refusal keeps none of an input's values, so its event names none of
// them (§3.7).
export function refusedSpills(
  verdict: UnservedVerdict,
  inputs: readonly NewInput[],
): string[] {
  const refused = new Set(
    verdict.append.flatMap(({ kind, data }) =>
      kind === "input.refused" ? [(data as { inputId: string }).inputId] : [],
    ),
  );
  const spilled = inputs
    .filter(({ data }) => refused.has(data.inputId))
    .flatMap((input) => valueEntries(input).map(({ blob }) => blob));
  return [...new Set(spilled)];
}

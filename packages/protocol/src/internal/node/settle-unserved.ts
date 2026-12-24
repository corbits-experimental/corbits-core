import { randomId, systemClock } from "../ambient.ts";
import { FORMAT } from "../events/envelope.ts";
import type { NewEvent } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import { stateOf, type DutyNode } from "./node.ts";
import type { Waiting } from "../ports/inbox.ts";
import type { Abandoned } from "../ports/lease.ts";
import type { RunState } from "../projections/run-state.ts";
import { START_LEASE_TTL_MS } from "./start.ts";
import {
  pendingInputs,
  refusedSpills,
  unservedDueInMs,
  unservedVerdict,
  type UnservedEvent,
  type UnservedSeen,
} from "./unserved.ts";

// What a node's look at a run's wait came to: `ended`, the node appended
// to it; else, when it has work and a bound, how long until that work will
// have waited out the bound.
export interface UnservedLook {
  readonly ended: boolean;
  readonly dueInMs?: number;
}

// What the stores listed of the run, when the node found it by listing
// them; else it asks them of the run.
export interface UnservedListed {
  readonly abandoned?: Abandoned;
  readonly waiting?: Waiting;
}

type Ended = (events: readonly NewEvent[]) => Promise<void>;

const NOTHING: UnservedLook = { ended: false };

// The most inputs a node pulls to settle a run. Any past them stay queued
// and are refused at a later look, once the run has ended.
const PULL_MAX = 1_000;

const lookOf = (dueInMs: number | undefined): UnservedLook =>
  dueInMs === undefined ? NOTHING : { ended: false, dueInMs };

async function listedOf(
  node: DutyNode,
  runId: RunId,
  signal?: AbortSignal,
): Promise<UnservedListed> {
  const { lease, inbox } = node.ports;
  const [[abandoned], [waiting]] = await Promise.all([
    lease.abandoned({ limit: 1, runId }, signal),
    inbox.waiting({ limit: 1, runId }, signal),
  ]);
  return {
    ...(abandoned === undefined ? {} : { abandoned }),
    ...(waiting === undefined ? {} : { waiting }),
  };
}

// What the node sees of the run's wait before it holds the lease, or
// undefined when the run has no bound: a run that gives none is bounded only
// once a cancel is queued, which the node peeks for without taking it.
async function boundSeen(
  node: DutyNode,
  state: RunState,
  listed: UnservedListed | undefined,
  signal?: AbortSignal,
): Promise<(UnservedSeen & UnservedListed) | undefined> {
  const { runId = "", scheduleToStartMs } = state.status;
  const seen = {
    held: false,
    ...(listed ?? (await listedOf(node, runId, signal))),
  };
  if (scheduleToStartMs !== undefined) return seen;
  if (seen.waiting === undefined) return undefined;
  const inputs = await node.ports.inbox.pull({ runId, max: PULL_MAX }, signal);
  return { ...seen, inputs };
}

// The verdict's events, stamped as the node's under `lease`: the run's end
// is caused by the cancel before it, or by `run.started`, whose bound it
// keeps.
function stamped(
  node: DutyNode,
  state: RunState,
  lease: number,
  append: readonly UnservedEvent[],
): NewEvent[] {
  const { runId = "", startedId = "" } = state.status;
  const at = (node.clock ?? systemClock)().toISOString();
  const mint = node.ids ?? randomId;
  const actor = { executorId: node.executorId, lease };
  let cause = startedId;
  return append.map((draft) => {
    const id = mint();
    const ends = draft.kind === "run.cancelled" || draft.kind === "run.failed";
    const event = {
      v: FORMAT,
      runId,
      id,
      at,
      ...(ends ? { causationId: cause } : {}),
      actor,
      ...draft,
    } as NewEvent;
    if (draft.kind === "input.cancel") cause = id;
    return event;
  });
}

// The run held under the node's lease `lease`, and the abandonment the
// stores listed before the node took it.
interface Leased {
  readonly runId: RunId;
  readonly lease: number;
  readonly abandoned: Abandoned | undefined;
}

// What the node sees of the run under its lease: its state, the inputs due,
// the stale ones acked, and the wait read again without them. The run's
// abandonment counts only while the node's lease is the one after the
// abandoned one: anyone else's acquire since then took the work up.
async function proven(
  node: DutyNode,
  { runId, lease, abandoned }: Leased,
  signal?: AbortSignal,
): Promise<{ state: RunState; seen: UnservedSeen }> {
  const { inbox } = node.ports;
  const state = await stateOf(node, runId, signal);
  const inputs = await inbox.pull({ runId, max: PULL_MAX }, signal);
  const pending = new Set(pendingInputs(state, inputs));
  const stale = inputs.flatMap((input) =>
    pending.has(input) ? [] : [input.data.inputId],
  );
  if (stale.length > 0) await inbox.ack({ runId, inputIds: stale }, signal);
  const [waiting] = await inbox.waiting({ limit: 1, runId }, signal);
  const kept = abandoned !== undefined && lease === abandoned.lease + 1;
  const seen = {
    held: false,
    ...(kept ? { abandoned } : {}),
    ...(waiting === undefined ? {} : { waiting }),
    inputs,
  };
  return { state, seen };
}

// Whether the run still has work for an executor, so the node releases it
// unfinished.
const working = (state: RunState, seen: UnservedSeen): boolean =>
  state.status.status === "running" &&
  (state.head === 1 ||
    state.inFlight.length > 0 ||
    pendingInputs(state, seen.inputs ?? []).length > 0);

// The blobs the inputs the node refused had spilled that no event names
// (§3.7). A name the log holds stays: a caller may push an input already
// in its stored form, naming a value of the run.
async function unputRefused(
  node: DutyNode,
  runId: RunId,
  spilled: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  const { blobs, logStore } = node.ports;
  if (blobs === undefined || spilled.length === 0) return;
  const logged = await logStore.read({ runId }, signal);
  const named = new Set(
    logged.flatMap((event) => (event.blobs ?? []).map(({ blob }) => blob)),
  );
  const ids = spilled.filter((blob) => !named.has(blob));
  if (ids.length > 0) await blobs.delete({ runId, ids }, signal);
}

// The node's settling under its lease: what it came to, and whether it
// leaves work behind.
async function underLease(
  node: DutyNode,
  leased: Leased,
  ended: Ended,
  signal?: AbortSignal,
): Promise<{ look: UnservedLook; unfinished: boolean }> {
  const { state, seen } = await proven(node, leased, signal);
  const verdict = unservedVerdict(state, seen);
  if (verdict.append.length === 0) {
    const look = lookOf(unservedDueInMs(state, seen));
    return { look, unfinished: working(state, seen) };
  }
  const { runId, lease } = leased;
  const events = stamped(node, state, lease, verdict.append);
  const appended = await node.ports.logStore.append(
    { runId, expectedSeq: state.head, lease, events },
    signal,
  );
  if (!appended.ok) return { look: NOTHING, unfinished: true };
  await node.ports.inbox.ack({ runId, inputIds: [...verdict.ack] }, signal);
  const spilled = refusedSpills(verdict, seen.inputs ?? []);
  await unputRefused(node, runId, spilled, signal);
  await ended(events);
  return { look: { ended: true }, unfinished: false };
}

// A run's wait settled by the node: once its work has
// waited past its bound with no lease held, the node takes the lease,
// pulls what is due, acks its stale inputs, and judges again under the
// lease (`unservedVerdict`). When the verdict ends the run, or refuses an
// ended run's inputs, the node appends it at the head, acks what it
// pulled, calls `ended` with the events while it still holds the lease,
// for the duties they create, and releases finished. Else, or when
// anything fails, it releases unfinished while work remains. A run that
// gives no bound is settled so once a cancel is queued, under
// `CANCEL_SCHEDULE_TO_START_MS`. `listed` is what the stores answered of
// the run when the node listed them.
export async function settleUnserved(
  node: DutyNode,
  state: RunState,
  listed: UnservedListed | undefined,
  ended: Ended,
  signal?: AbortSignal,
): Promise<UnservedLook> {
  const { runId } = state.status;
  if (runId === undefined) return NOTHING;
  const seen = await boundSeen(node, state, listed, signal);
  if (seen === undefined) return NOTHING;
  const due = unservedDueInMs(state, seen);
  if (due === undefined || due > 0) return lookOf(due);
  const { lease } = node.ports;
  const { executorId } = node;
  const ttlMs = node.leaseTtlMs ?? START_LEASE_TTL_MS;
  const held = await lease.acquire({ runId, executorId, ttlMs }, signal);
  if (!held.ok) return NOTHING;
  const leased = { runId, lease: held.lease, abandoned: seen.abandoned };
  let unfinished = true;
  try {
    const settled = await underLease(node, leased, ended, signal);
    ({ unfinished } = settled);
    return settled.look;
  } finally {
    try {
      // Not under `signal`: a caller that gave up still frees the lease.
      await lease.release({ runId, lease: held.lease, unfinished });
    } catch {
      // Releasing is a courtesy; the short lease expires on its own.
    }
  }
}

import { listingBytes } from "../blobs/bytes.ts";
import { QUEUED_READ } from "./erase-in-use.ts";
import {
  erasureRecord,
  inlineValues,
  named,
  recorded,
} from "./erasure-record.ts";
import type { Event, NewInput } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import type { LeaseAnswer, Reconcile, Verdict } from "./node-task.ts";
import { noSuchRun, runBusy, runDeleted } from "./operate.ts";
import { runState } from "../projections/run-state.ts";
import { refuse, type Failure } from "../shapes/misc.ts";
import { isTerminal } from "../projections/terminal.ts";

// The verdicts of the node's removals: pure, over
// the lease's answer and what the driver read under it (`runTask`).

// What `eraseRun`, `eraseValues`, `eraseUnnamed` and `deleteRun` answer.
export type Removed = { ok: true } | { ok: false; error: Failure };

const OK: Removed = { ok: true };

// What a removal of a run decides on: the lease's answer and, under a held
// lease, the run's log; under a retired one, the head of what is left.
export interface RemoveFacts {
  readonly runId: RunId;
  readonly lease: LeaseAnswer;
  readonly events: readonly Event[];
  readonly head?: number;
}

// `eraseRun`'s facts add who ordered it, for its record, and the node's
// spill threshold, for the refusal that names it.
export interface EraseRunFacts extends RemoveFacts {
  readonly principal?: string;
  readonly over: number;
}

const runLive = (runId: RunId): Removed =>
  refuse("run-live", `run ${runId} has not ended: cancel it first`);

// A run's content outside its log: every blob, then every queued input.
// Deleted only, for an id that may yet start a run.
const CONTENT: readonly Reconcile[] = [
  { op: "blobs.delete" },
  { op: "inbox.delete" },
];

// The same content deleted and its stores closed for good, so no input
// pushed and no bytes put after are kept: for a run erased whole or
// deleted. The inbox first, so no input naming fresh bytes is queued while
// the blob store closes.
const CLOSE: readonly Reconcile[] = [
  { op: "inbox.close" },
  { op: "blobs.close" },
];

// Refused before the log is looked at: someone else holds the lease, or
// the run's delete has begun (its lease retired).
function unheld(facts: RemoveFacts): Verdict<Removed> | undefined {
  if ("busy" in facts.lease) return { answer: runBusy(facts.runId) };
  if ("retired" in facts.lease) return { answer: runDeleted(facts.runId) };
  return undefined;
}

// Erases every value of an ended run and keeps its log (§3.7): first its
// inbox and blob store closed, their content with them, then the record,
// `values.erased` with no `values`, at the head read, so no input or bytes
// arrive after the record. A retry that finds the record appends none and
// closes again, taking what a writer that died part way left. A run
// holding a value in an event is refused `values-inline`.
export function eraseRunVerdict(facts: EraseRunFacts): Verdict<Removed> {
  const refused = unheld(facts);
  if (refused !== undefined) return refused;
  const { runId, events } = facts;
  if (events.length === 0) return { answer: noSuchRun(runId) };
  if (!isTerminal(runState.fold(events))) return { answer: runLive(runId) };
  if (recorded(events)) return { answer: OK, reconcile: CLOSE };
  const inline = inlineValues(events);
  const [first] = inline;
  if (first !== undefined) {
    const over = String(facts.over);
    const message = `run ${runId} holds ${String(inline.length)} values in its events, which are never changed, the first at ${named(first)}: this node keeps values of up to ${over} bytes in their events; delete the run instead, or run the node with spill: { over: 0 } so every value of a run is erasable`;
    return { answer: refuse("values-inline", message) };
  }
  const append = {
    expectedSeq: events.length,
    events: [erasureRecord(undefined, facts.principal)],
    refused: runBusy(runId),
  };
  return { answer: OK, before: CLOSE, append };
}

// Removes an ended run (§2.2): its lease retired first, so its id starts
// no run again (a retire the lease answers `LeaseLost` stops it, removing
// nothing), then its content with its stores closed, then its log. An id
// with no log loses its content but keeps its lease and its stores open,
// since it may yet start a run, and is `no-such-run`. A run whose lease was
// already retired is a delete that stopped half way: what is left goes.
export function deleteRunVerdict(facts: RemoveFacts): Verdict<Removed> {
  const { runId, lease, events } = facts;
  if ("busy" in lease) return { answer: runBusy(runId) };
  const all: Reconcile[] = [...CLOSE, { op: "logStore.delete" }];
  if ("retired" in lease) {
    if ((facts.head ?? 0) === 0) return { answer: noSuchRun(runId) };
    return { answer: OK, reconcile: all };
  }
  if (events.length === 0) {
    return { answer: noSuchRun(runId), reconcile: CONTENT };
  }
  if (!isTerminal(runState.fold(events))) return { answer: runLive(runId) };
  return { answer: OK, reconcile: [{ op: "lease.retire" }, ...all] };
}

// What `eraseUnnamed` decides on: the head; when there is a log, the log
// and the inputs queued for the run, as many as `QUEUED_READ`, read once
// the driver's fencing append made the node's lease the log's (a refused
// fence is a busy lease).
export interface UnnamedFacts {
  readonly runId: RunId;
  readonly lease: LeaseAnswer;
  readonly head: number;
  readonly events?: readonly Event[];
  readonly queued?: readonly NewInput[];
}

// Deletes every blob of a run that neither its log nor a queued input
// names (§3.7), through one `blobs.delete` with `except`; records nothing.
// A queue past what was read could name blobs unseen: `run-busy`.
export function eraseUnnamedVerdict(facts: UnnamedFacts): Verdict<Removed> {
  const { runId, lease, head, events = [], queued = [] } = facts;
  if ("busy" in lease) return { answer: runBusy(runId) };
  if ("retired" in lease) return { answer: runDeleted(runId) };
  if (head === 0) return { answer: noSuchRun(runId) };
  if (queued.length >= QUEUED_READ) return { answer: runBusy(runId) };
  const carriers = [...events, ...queued.map((input) => listingBytes(input))];
  const names = carriers.flatMap((c) => (c.blobs ?? []).map((e) => e.blob));
  const except = [...new Set(names)];
  return { answer: OK, reconcile: [{ op: "blobs.delete", except }] };
}

import { erasedBy, isErased } from "../blobs/spill.ts";
import { bytesOf, heldInUse, queuedInUse } from "./erase-in-use.ts";
import type { RemoveFacts, Removed } from "./erase-verdicts.ts";
import { blobsOf, erasureRecord, unnamedBytes } from "./erasure-record.ts";
import type { NewInput } from "../events/schema.ts";
import type { Verdict } from "./node-task.ts";
import { noSuchRun, runBusy, runDeleted } from "./operate.ts";
import { runState } from "../projections/run-state.ts";
import type { ValuePosition, ValueRef } from "../shapes/value-ref.ts";
import { isTerminal } from "../projections/terminal.ts";

// What `eraseValues` decides on: the run's log under the lease, the values
// asked for (`positions`) and the bytes named by blob (`named`), who
// ordered it, the node's spill threshold, and, when the verdict needs them
// (`queueNeeded`), the inputs queued for the run.
export interface ValuesFacts extends RemoveFacts {
  readonly positions: readonly ValuePosition[];
  readonly named: readonly string[];
  readonly principal?: string;
  readonly over: number;
  readonly queued?: readonly NewInput[];
}

// The blobs an erasure takes, or the verdict that refuses it before any
// queued input is looked at.
type Plan =
  | { readonly verdict: Verdict<Removed> }
  | {
      readonly ids: string[];
      readonly bytes: string[];
      readonly live: boolean;
    };

function plan(facts: ValuesFacts): Plan {
  const { runId, lease, events, positions, named } = facts;
  if ("busy" in lease) return { verdict: { answer: runBusy(runId) } };
  if ("retired" in lease) return { verdict: { answer: runDeleted(runId) } };
  if (events.length === 0) return { verdict: { answer: noSuchRun(runId) } };
  const ids = blobsOf(events, positions, facts.over);
  if (!Array.isArray(ids)) return { verdict: { answer: ids } };
  const unnamed = unnamedBytes(events, named);
  if (unnamed !== undefined) return { verdict: { answer: unnamed } };
  const bytes = [...new Set([...bytesOf(events, positions), ...named])];
  const live = !isTerminal(runState.fold(events));
  if (live) {
    const held = heldInUse(runId, events, positions, bytes);
    if (held !== undefined) return { verdict: { answer: held } };
  }
  return { ids, bytes, live };
}

// Whether the verdict reads the run's queue: a live run losing bytes that
// its state does not hold, which a queued input may still name.
export function queueNeeded(facts: ValuesFacts): boolean {
  const planned = plan(facts);
  return !("verdict" in planned) && planned.live && planned.bytes.length > 0;
}

// Erases named values of a run and keeps its log: the
// record, `values.erased` naming those no record covers yet and every
// bytes blob the erasure takes, then their blobs. A retry finds its
// record and appends none. Of a live run it erases only what its state no
// longer holds and no queued input names.
export function eraseValuesVerdict(facts: ValuesFacts): Verdict<Removed> {
  const planned = plan(facts);
  if ("verdict" in planned) return planned.verdict;
  const { ids, bytes, live } = planned;
  const { runId, events, positions } = facts;
  if (live) {
    const queued = queuedInUse(runId, facts.queued ?? [], bytes);
    if (queued !== undefined) return { answer: queued };
  }
  const erased = erasedBy(events);
  const fresh: ValueRef[] = [
    ...positions.filter((ref) => !isErased(erased, ref.seq, ref.path)),
    ...bytes
      .filter((blob) => erased.through === 0 && !erased.blobs.has(blob))
      .map((blob) => ({ blob })),
  ];
  const reconcile = [{ op: "blobs.delete" as const, ids: [...ids, ...bytes] }];
  if (fresh.length === 0) return { answer: { ok: true }, reconcile };
  const append = {
    expectedSeq: events.length,
    events: [erasureRecord(fresh, facts.principal)],
    refused: runBusy(runId),
  };
  return { answer: { ok: true }, append, reconcile };
}

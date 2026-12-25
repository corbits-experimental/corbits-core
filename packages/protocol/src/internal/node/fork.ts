import { erasedBy, isErased } from "../blobs/erased.ts";
import { valueEntries } from "../events/positions.ts";
import { copyBlobs, renamed } from "../blobs/bytes.ts";
import { refuse, type Failure } from "../shapes/misc.ts";
import { formatFailure } from "../events/envelope.ts";
import type { Event, NewEvent } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import {
  newRun,
  newRunId,
  noSuchRun,
  runIdOf,
  type NewRun,
} from "./operate.ts";
import { appendFirst, type StartNode } from "./start.ts";

export interface ForkRequest {
  // The run to copy, and the seq of the last event the copy keeps.
  readonly from: string;
  readonly through: number;
  // The new run's id; minted with the node's `ids` when left out.
  readonly runId?: string;
}

// A cause and its decision are one batch, so a prefix is a
// log only where a batch ends. Every batch after the first two begins with
// its cause, an input or an outcome, or is the node's record of an
// erasure; a log of `run.started` alone is how a node leaves every run.
function cuttable(events: readonly Event[], through: number): boolean {
  const next = events[through];
  return (
    through === 1 ||
    next === undefined ||
    next.kind.startsWith("input.") ||
    next.kind.startsWith("outcome.") ||
    next.kind === "values.erased"
  );
}

function nearest(events: readonly Event[], through: number): number[] {
  const below = events
    .slice(0, through)
    .findLast((event) => cuttable(events, event.seq))?.seq;
  const above = events
    .slice(through)
    .find((event) => cuttable(events, event.seq))?.seq;
  return [below, above].filter((seq) => seq !== undefined);
}

// The new run's events: the prefix bare, under the new id, each with its id,
// time and format, and every blob name it holds its copy's, for the node to
// seal as it seals any batch. The store assigns `seq`
// again, in the same order. A bound on the run's wait for an executor is
// kept: the fork is released unfinished, and its wait counts from then.
function rehome(
  event: Event,
  runId: RunId,
  names: ReadonlyMap<string, string>,
): NewEvent {
  const { seq: _seq, prev: _prev, proof: _proof, ...rest } = event;
  return renamed(Object.assign(rest, { runId }), names) as NewEvent;
}

// The first `through` events of run `from`, or why they are no log.
export function prefixOf(
  events: readonly Event[],
  from: RunId,
  through: number,
): Event[] | { ok: false; error: Failure } {
  if (!Number.isInteger(through) || through < 1 || events.length < through) {
    return refuse(
      "not-found",
      `run ${from} has no event at seq ${String(through)}`,
    );
  }
  if (!cuttable(events, through)) {
    const near = nearest(events, through).map(String).join(" or ");
    return refuse(
      "invalid-request",
      `run ${from} cannot be cut through seq ${String(through)}: the event after it belongs to the same batch; cut through ${near}`,
    );
  }
  const prefix = events.slice(0, through);
  // A prefix in a format this node does not read is not copied as a log.
  const format = prefix.map((event) => formatFailure(event)).find(Boolean);
  return format ? { ok: false, error: format } : prefix;
}

// Starts a new run whose log is the first `through` events of `from`
//, appended at once under the new run's lease, as
// `startRun` appends `run.started`. The executor that next holds the new run
// carries on from there: an intent in flight at the cut is recovered.
export async function forkRun(
  node: StartNode,
  req: ForkRequest,
  signal?: AbortSignal,
): Promise<NewRun> {
  const { through } = req;
  const source = runIdOf(req.from);
  if (!source.ok) return source;
  const from = source.runId;
  const events = await node.ports.logStore.read({ runId: from }, signal);
  if (events.length === 0) return noSuchRun(from);
  const prefix = prefixOf(events, from, through);
  if (!Array.isArray(prefix)) return prefix;
  const id = newRunId(node, req.runId);
  if (!id.ok) return id;
  const { runId } = id;
  if (runId === from) {
    const message = `a fork of run ${from} needs an id of its own`;
    return refuse("invalid-request", message);
  }
  const gone = await erasedValue(node, events, prefix, signal);
  if (gone !== undefined) return refuse("not-found", gone);
  const ids = prefix.flatMap((e) => (e.blobs ?? []).map(({ blob }) => blob));
  // Copied under the new run's lease into a run with no log, so a fork that
  // is refused leaves nothing under the new id; a retried fork finds its
  // copy in place, its event ids the same, and its append answers as the
  // first did.
  const first = async (_: number, fresh: boolean): Promise<NewEvent[]> => {
    const { blobs } = node.ports;
    const names =
      fresh && blobs !== undefined
        ? await copyBlobs(blobs, from, runId, ids, signal)
        : new Map<string, string>();
    return prefix.map((e) => rehome(e, runId, names));
  };
  return newRun(await appendFirst(node, runId, first, false, signal), runId);
}

// Why the prefix cannot be copied: a value of it erased, or not in the
// node's blob store; bytes are read when used, so only a value gone
// refuses it. A record anywhere in the run covers what is before it.
async function erasedValue(
  node: StartNode,
  events: readonly Event[],
  prefix: readonly Event[],
  signal?: AbortSignal,
): Promise<string | undefined> {
  const from = events[0]?.runId ?? "";
  const ids = valuesOf(prefix).map(({ blob }) => blob);
  if (ids.length === 0) return undefined;
  const sizes = node.ports.blobs
    ? await node.ports.blobs.stat({ runId: from, ids }, signal)
    : [];
  return goneValue(events, prefix, sizes);
}

const valuesOf = (prefix: readonly Event[]) =>
  prefix.flatMap((e) =>
    valueEntries(e).map(({ path, blob }) => ({ seq: e.seq, path, blob })),
  );

// The verdict of `erasedValue` over the sizes the node's blob store holds
// of the prefix's values, in order (none held: an empty list).
export function goneValue(
  events: readonly Event[],
  prefix: readonly Event[],
  sizes: readonly (number | undefined)[],
): string | undefined {
  const from = events[0]?.runId ?? "";
  const erased = erasedBy(events);
  const gone = valuesOf(prefix).find(
    ({ seq, path }, i) => isErased(erased, seq, path) || sizes[i] === undefined,
  );
  return gone === undefined
    ? undefined
    : `run ${from}'s value at seq ${String(gone.seq)} ${gone.path} is erased or not in the node's blob store: a run whose content was erased is not forked`;
}

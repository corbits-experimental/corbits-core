import { SPILL_OVER_BYTES } from "../blobs/spill.ts";
import { QUEUED_READ } from "./erase-in-use.ts";
import { removeRun, type BlobNode, type Removed } from "./erase.ts";
import {
  eraseValuesVerdict,
  queueNeeded,
  type ValuesFacts,
} from "./erase-values-verdict.ts";
import type { EraseOptions } from "./erasure-record.ts";
import type { RunId } from "../shapes/ids.ts";
import type { LeaseAnswer } from "./node-task.ts";
import { refuse } from "../shapes/misc.ts";
import { isPosition, type ValueRef } from "../shapes/value-ref.ts";

// Erases named values of a run and keeps its log: first the record, then their blobs. A value is
// named by its position and takes the bytes its event lists there; bytes
// are named by their blob. The run's queue is read only when the verdict
// needs it, so nothing is ever decided on a value that is gone.
export function eraseValues(
  node: BlobNode,
  runId: string,
  values: readonly ValueRef[],
  options: EraseOptions = {},
): Promise<Removed> {
  const { signal, principal } = options;
  if (values.length === 0) {
    return Promise.resolve(
      refuse("invalid-request", "name at least one value to erase"),
    );
  }
  const positions = values.filter((ref) => isPosition(ref));
  const named = values.flatMap((ref) => (isPosition(ref) ? [] : [ref.blob]));
  const over = node.spill?.over ?? SPILL_OVER_BYTES;
  const by = principal === undefined ? {} : { principal };
  const read = async (id: RunId, lease: LeaseAnswer): Promise<ValuesFacts> => {
    const held = "held" in lease;
    const events = held
      ? await node.ports.logStore.read({ runId: id }, signal)
      : [];
    const facts = { runId: id, lease, events, positions, named, over, ...by };
    if (!queueNeeded(facts)) return facts;
    const pull = { runId: id, max: QUEUED_READ };
    return { ...facts, queued: await node.ports.inbox.pull(pull, signal) };
  };
  const task = (id: RunId) => ({
    read: (lease: LeaseAnswer) => read(id, lease),
    verdict: eraseValuesVerdict,
  });
  return removeRun(node, runId, task, signal);
}

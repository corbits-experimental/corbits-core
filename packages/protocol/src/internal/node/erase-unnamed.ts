import { QUEUED_READ } from "./erase-in-use.ts";
import { removeRun, type BlobNode, type Removed } from "./erase.ts";
import { eraseUnnamedVerdict, type UnnamedFacts } from "./erase-verdicts.ts";
import type { RunId } from "../shapes/ids.ts";
import type { LeaseAnswer } from "./node-task.ts";

// What `eraseUnnamed` reads under a held lease, which the driver has
// already made the log's by its fencing append (`leased`), so no holder
// whose lease ran out appends a name between the read and the delete: the
// head, and for a run with a log, the log and its queue.
async function unnamedFacts(
  node: BlobNode,
  runId: RunId,
  lease: LeaseAnswer,
  signal?: AbortSignal,
): Promise<UnnamedFacts> {
  if (!("held" in lease)) return { runId, lease, head: 0 };
  const { logStore, inbox } = node.ports;
  const head = await logStore.head({ runId }, signal);
  if (head === 0) return { runId, lease, head };
  const events = await logStore.read({ runId }, signal);
  const queued = await inbox.pull({ runId, max: QUEUED_READ }, signal);
  return { runId, lease, head, events, queued };
}

// Deletes every blob of a run that neither its log nor an input queued for
// it names: bytes put for a
// start or an input that never came, which no erasure of values can name.
// Through one `blobs.delete` with `except`, which a store that does not
// know `except` refuses, deleting nothing, rather than deleting
// everything. A put still streaming is no blob until its bytes end and is
// untouched; one that ended and is not yet named goes: no clock tells it
// from one abandoned.
export function eraseUnnamed(
  node: BlobNode,
  runId: string,
  signal?: AbortSignal,
): Promise<Removed> {
  const task = (id: RunId) => ({
    read: (lease: LeaseAnswer) => unnamedFacts(node, id, lease, signal),
    verdict: eraseUnnamedVerdict,
  });
  return removeRun(node, runId, task, signal);
}

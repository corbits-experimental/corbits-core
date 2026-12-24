import type { BlobDescriptor } from "../shapes/blob.ts";
import { parentOf } from "../projections/readers.ts";
import type { PortResult } from "../events/intents.ts";
import type {
  DrivenPortName,
  OpName,
  PortInput,
  PortOutput,
} from "../events/port-ops.ts";
import type { IntentId, Name, RunId } from "../shapes/ids.ts";
import type { RunState } from "../projections/run-state.ts";
import type { Labels } from "../shapes/misc.ts";
import type { ByteRange, ByteStream } from "./blobs.ts";

// How a port reads the bytes a value names: the content
// of the blob a descriptor names, or `range` of it in content offsets.
// Bytes the run no longer holds reject with `BytesAbsent`, which the
// call's outcome records as a failure with code "absent".
export interface BytesReader {
  open(
    descriptor: BlobDescriptor,
    range?: ByteRange,
    signal?: AbortSignal,
  ): Promise<ByteStream>;
}

// Which run and intent a call serves, and whom the run is for. Outside the
// input so the input stays exactly what the PortOps table says; a port uses
// it to key its own idempotency, to label what it does, and to scope what
// it offers to the run's director (its own tools) and to whom the run is
// for.
export interface PortContext {
  runId: RunId;
  intentId: IntentId;
  // A module op's idempotency identity: the key its intent names, or else
  // `<runId>/<intentId>`.
  key?: string;
  directorRef: Name;
  // As the run's `run.started` says, when it says.
  principal?: string;
  labels?: Labels;
  // The run that started this one as its child; absent for a run no parent
  // started.
  parentRunId?: RunId;
  bytes: BytesReader;
}

// The context of a call an intent of the run makes, read off the run's
// state, so a port never reads the log for it.
export function portContext(
  state: RunState,
  intentId: IntentId,
  bytes: BytesReader,
): PortContext {
  const { runId = "", directorRef = "", principal, labels } = state.status;
  const parentRunId = parentOf(state)?.parentRunId;
  return {
    runId,
    intentId,
    directorRef,
    bytes,
    ...(principal === undefined ? {} : { principal }),
    ...(labels === undefined ? {} : { labels }),
    ...(parentRunId === undefined ? {} : { parentRunId }),
  };
}

// Every intent-driven port is its row of the PortOps table: the port input
// in, a result or a Failure out. An aborted signal is a Failure with code
// "aborted", never a throw.
type DrivenPort<P extends DrivenPortName> = {
  [O in OpName<P>]: (
    input: PortInput<P, O>,
    context: PortContext,
    signal: AbortSignal,
  ) => Promise<PortResult<PortOutput<P, O>>>;
};

// Live display of a reply as it streams is a decorator around this port,
// outside the protocol: what the log records is the finished turn.
export type Inference = DrivenPort<"inference">;
export type Tools = DrivenPort<"tools">;
export type Messaging = DrivenPort<"messaging">;
export type Access = DrivenPort<"access">;
export type Secrets = DrivenPort<"secrets">;
export type Isolation = DrivenPort<"isolation">;

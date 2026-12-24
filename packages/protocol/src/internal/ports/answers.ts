import { type } from "arktype";
import { ExecutorId, RunId } from "../shapes/ids.ts";
import { Failure, IsoTime, safeInteger } from "../shapes/misc.ts";
import { LeaseNumber } from "./lease.ts";

// The storage ports' answers as schemas, beside the plain types the ports
// declare, so the port descriptions (`describe.ts`) and the published JSON
// Schema state every answer as data. Internal: the exported names stay the
// TypeScript types; port-descriptions.test.ts holds each schema to its type.

const head = safeInteger(0);

const appended = type({ "+": "reject", ok: "true", head, "owed?": "true" });

// What any store answers: never `owed`, `ChainBroken`,
// `RunErased` or `TooLarge`, which a node's decorators add.
export const StoreAppendResult = type({
  "+": "reject",
  ok: "true",
  head,
}).or({
  "+": "reject",
  ok: "false",
  error: "'LeaseLost' | 'SequenceConflict' | 'DuplicateEvent'",
});

export const AppendResultShape = appended
  .or({
    "+": "reject",
    ok: "false",
    error:
      "'LeaseLost' | 'SequenceConflict' | 'DuplicateEvent' | 'ChainBroken' | 'RunErased'",
  })
  .or({ "+": "reject", ok: "false", error: "'TooLarge'", index: head });

export const ListRunsResultShape = type({
  "+": "reject",
  runIds: RunId.array(),
  "cursor?": "string",
});

export const AcquireResultShape = type({
  "+": "reject",
  ok: "true",
  lease: LeaseNumber,
  expiresAt: IsoTime,
})
  .or({ "+": "reject", ok: "false", heldBy: ExecutorId })
  .or({ "+": "reject", ok: "false", retired: "true" });

export const RenewResultShape = type({
  "+": "reject",
  ok: "true",
  expiresAt: IsoTime,
}).or({ "+": "reject", ok: "false", error: "'LeaseLost'" });

export const ReleaseResultShape = type({ "+": "reject", ok: "true" }).or({
  "+": "reject",
  ok: "false",
  error: "'LeaseLost'",
});

export const AbandonedShape = type({
  "+": "reject",
  runId: RunId,
  lease: LeaseNumber,
  waitedMs: safeInteger(0),
});

export const HolderShape = type({
  "+": "reject",
  executorId: ExecutorId,
  lease: LeaseNumber,
  expiresAt: IsoTime,
});

export const WaitingShape = type({
  "+": "reject",
  runId: RunId,
  waitedMs: safeInteger(0),
});

export const PushResultShape = type({ "+": "reject", ok: "true" }).or({
  "+": "reject",
  ok: "false",
  error: Failure,
});

// What any inbox answers: it takes every input for a run it has not
// closed, and refuses one for a run it closed, `run-closed`; only a
// decorator refuses for another reason.
export const StorePushResult = type({ "+": "reject", ok: "true" }).or({
  "+": "reject",
  ok: "false",
  error: { "+": "reject", code: "'run-closed'", message: "string" },
});

// The in-process put without its bytes, which travel beside it.
export const PutBlobRequestHead = type({
  "+": "reject",
  runId: RunId,
  "size?": safeInteger(0),
  "stored?": "true",
});

// The size of each blob asked for, or null for one the run does not hold.
export const StatBlobsAnswer = safeInteger(0).or("null").array();

// The answers as defs of protocol.schema.json, under these names.
export const ANSWER_DEFS = {
  AppendResult: AppendResultShape,
  "AppendResult.store": StoreAppendResult,
  ListRunsResult: ListRunsResultShape,
  AcquireResult: AcquireResultShape,
  RenewResult: RenewResultShape,
  ReleaseResult: ReleaseResultShape,
  Abandoned: AbandonedShape,
  Holder: HolderShape,
  Waiting: WaitingShape,
  PushResult: PushResultShape,
  "PushResult.store": StorePushResult,
  PutBlobRequestHead,
} as const;

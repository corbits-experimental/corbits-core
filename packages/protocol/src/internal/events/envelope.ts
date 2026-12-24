import { type } from "arktype";
import { EventId, ExecutorId, RunId } from "../shapes/ids.ts";
import { Proof } from "../shapes/proof.ts";
import { BlobEntry } from "../ports/blobs.ts";
import { LeaseNumber } from "../ports/lease.ts";
import type { Failure } from "../shapes/misc.ts";
import { IsoTime, safeInteger } from "../shapes/misc.ts";

// The format this package reads and writes: what every
// event's `v` says, set by its writer and covered by its chain.
export const FORMAT = 1;

// The envelope's fields, spelled once: `Envelope` checks them alone and every
// event variant spreads them beside its kind and data, since two closed
// shapes do not intersect.
export const ENVELOPE = {
  "+": "reject",
  v: type.unit(FORMAT),
  runId: RunId,
  seq: safeInteger(1),
  id: EventId,
  at: IsoTime,
  "causationId?": EventId,
  actor: { "+": "reject", executorId: ExecutorId, lease: LeaseNumber },
  // Written by the node's integrity scheme at its door,
  // absent without one; a writer sends neither.
  "prev?": "string > 0",
  "proof?": Proof,
  // The values of `data` its writer put in the run's
  // blobs, absent when there are none.
  "blobs?": BlobEntry.array().atLeastLength(1),
} as const;

export const Envelope = type(ENVELOPE);
export type Envelope = typeof Envelope.infer;

// Distributes over a union so each event variant keeps its own kind and data.
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

// The one refusal of an event whose `v` this reader does not know
//, as a Failure for a reader that answers one.
export function formatFailure(event: {
  readonly seq?: number;
  readonly v?: unknown;
}): Failure | undefined {
  if (event.v === FORMAT) return undefined;
  const at = event.seq === undefined ? "" : `seq ${String(event.seq)}: `;
  const message = `${at}format ${String(event.v)}, and this reader reads up to ${String(FORMAT)}`;
  return { code: "unsupported-format", message };
}

// The same refusal thrown, by a reader whose answer is a value rather than a
// result: a fold, a follow.
export class UnsupportedFormat extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
    this.name = "UnsupportedFormat";
  }
}

// Throws `UnsupportedFormat` for an event of a format this reader does not
// know.
export function checkFormat(event: {
  readonly seq?: number;
  readonly v?: unknown;
}): void {
  const failure = formatFailure(event);
  if (failure) throw new UnsupportedFormat(failure);
}

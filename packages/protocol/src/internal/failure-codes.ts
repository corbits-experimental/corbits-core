// The normative Failure codes. `Failure.code` stays an
// open string so an adapter can add its own (factory table
// lists those of this repository's adapters), but one of these means exactly
// what the table says.
export type FailureCode =
  // Reserved to the executor.
  | "interrupted"
  | "aborted"
  | "port-error"
  | "invalid-output"
  | "invalid-commands"
  | "invalid-transition"
  | "director-error"
  | "envelope-lost"
  | "director-not-found"
  | "invalid-input"
  | "unserved-module"
  | "module-version"
  | "blobs-absent"
  // Any reader: a log it cannot read.
  | "unsupported-format"
  | "unknown-kind"
  // The executor and a node: an event or input over the size an event may
  // be, with no blob store to take its payloads.
  | "too-large"
  // A reader of bytes the run's blob store does not hold.
  | "absent"
  // Produced by a node refusing an operator's call.
  | "run-ended"
  | "no-such-run"
  | "run-exists"
  | "run-deleted"
  | "run-busy"
  | "unknown-module"
  | "run-live"
  | "value-in-use"
  | "blob-not-held"
  // Produced by an inbox or a blob store refusing a run it closed (erased
  // whole or deleted): no input or bytes for it again.
  | "run-closed"
  // Produced by a node failing a run whose work no executor took in time:
  // the first while its log is `run.started` alone, so nothing ran; the
  // second once an executor appended, so work may have acted.
  | "schedule-to-start-exceeded"
  | "unserved-after-start"
  // Produced by adapters.
  | "context-overflow"
  | "rate-limited"
  | "provider-error"
  | "invalid-request"
  | "unauthorized"
  | "not-found"
  | "denied"
  | "stale-version"
  | "start-failed"
  | "sidecar-lost";

// The codes only a node fails a run with, which no
// executor may write: a door refuses them, and the executor fails a command
// that gives one.
export const UNSERVED_CODES: ReadonlySet<string> = new Set<FailureCode>([
  "schedule-to-start-exceeded",
  "unserved-after-start",
]);

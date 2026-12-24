import { type } from "arktype";
import { NewInput } from "../events/schema.ts";
import { RunId } from "../shapes/ids.ts";
import type { DeleteRunRequest } from "./blobs.ts";
import { IsoTime, safeInteger, type Failure } from "../shapes/misc.ts";

// `notBefore`: the input is not delivered, and its run not listed as
// waiting, before that time by the inbox's clock: how a node queues a
// timer's firing when the timer is set.
export const PushRequest = type({
  runId: RunId,
  input: NewInput,
  "notBefore?": IsoTime,
});
export type PushRequest = typeof PushRequest.infer;

// An inbox refuses an input for a run it closed, `run-closed`, and a
// decorator in front of one may refuse an input it will not take (one
// checking who sent it, say); either says why as a Failure, and the input
// is then not queued.
export type PushResult = { ok: true } | { ok: false; error: Failure };

// `maxBytes`, as on a log store's read: the inputs sum to at most that many
// bytes of JCS, but for one larger than it, which is answered alone.
export const PullRequest = type({
  runId: RunId,
  max: safeInteger(1),
  "waitMs?": safeInteger(0),
  "maxBytes?": safeInteger(1),
});
export type PullRequest = typeof PullRequest.infer;

export const AckRequest = type({ runId: RunId, inputIds: "string[]" });
export type AckRequest = typeof AckRequest.infer;

// `runId`: that run alone, listed if it has an input deliverable now.
export const WaitingRequest = type({
  limit: safeInteger(1),
  "runId?": RunId,
});
export type WaitingRequest = typeof WaitingRequest.infer;

// A run listed as waiting: how long its input that has waited longest has
// been deliverable, by the store's own clock.
export interface Waiting {
  runId: RunId;
  waitedMs: number;
}

// At-least-once: an unacked input comes back on a later pull, and the
// executor's dedup on `inputId` makes that safe. With `waitMs`, an empty pull
// waits up to that long for a push, or for a delayed input to fall due,
// instead of returning at once. `waiting` lists the runs with an input
// deliverable now, each once, the one whose input has waited longest
// first, with how long: how a node finds work without visiting every run,
// and how long it has waited.
// `listen` resolves after a change at or after the call, an input
// deliverable for any run (a push, or a delayed input falling due), and may
// resolve with nothing changed; it rejects with an AbortError on abort.
// Only the node calls it, to know when to look again with `waiting`, which
// stays the truth; it is no remote operation. `delete` drops every input
// queued for the run, due or not: only the node calls it, as it erases or
// deletes the run, so no undelivered input outlives the
// run's content. `close` drops them too and closes the run for the store's
// life: every later push for it answers `run-closed`, so an input that
// races the run's erasure is refused rather than queued after it. Only the
// node calls it, and only for a run that is erased whole or deleted; a
// repeat is no error.
export interface Inbox {
  push(req: PushRequest, signal?: AbortSignal): Promise<PushResult>;
  pull(req: PullRequest, signal?: AbortSignal): Promise<NewInput[]>;
  ack(req: AckRequest, signal?: AbortSignal): Promise<void>;
  waiting(req: WaitingRequest, signal?: AbortSignal): Promise<Waiting[]>;
  listen(signal: AbortSignal): Promise<void>;
  delete(req: DeleteRunRequest, signal?: AbortSignal): Promise<void>;
  close(req: DeleteRunRequest, signal?: AbortSignal): Promise<void>;
}

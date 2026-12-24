import type { Accepted } from "../transition/accept.ts";
import { spillOne, valueEntries, type SpillOptions } from "../blobs/spill.ts";
import type { NewInput } from "../events/schema.ts";
import type { RunId } from "../shapes/ids.ts";
import { ENVELOPE_BYTES, findRun, noSuchRun } from "./operate.ts";
import type { RunState } from "../projections/run-state.ts";
import { RunClosedError } from "../ports/run-closed.ts";
import type { RunStates } from "./run-states.ts";
import { refuse } from "../shapes/misc.ts";
import type { StartNode } from "./start.ts";

// Who sent an input is whoever the node authenticated, never what the caller
// claims (§3.3, "Who answered"): `principal` on the input, or on an answer's
// `answer`. A module input's `principal` is in the wrapper the kernel owns, not
// its payload.
function stamped(input: NewInput, principal: string | undefined): NewInput {
  if (principal === undefined) return input;
  if (input.kind !== "input.answer") {
    return { ...input, data: { ...input.data, principal } } as NewInput;
  }
  const answer = { ...input.data.answer, principal };
  return { ...input, data: { ...input.data, answer } };
}

// How many of a run's queued inputs a node reads for an answer already on
// its way to a gate: a run waiting on a gate has few queued, if any.
const QUEUED_READ = 100;

// An answer to a gate that a queued answer has already answered is refused
// as one to a closed gate is (§3.3), since the executor would drop it. A
// pull removes nothing, so reading the queue is safe.
async function answeredAlready(
  inbox: InputNode["ports"]["inbox"],
  runId: RunId,
  input: NewInput,
  signal?: AbortSignal,
): Promise<Accepted | undefined> {
  if (input.kind !== "input.answer") return undefined;
  const { gateId } = input.data;
  const queued = await inbox.pull({ runId, max: QUEUED_READ }, signal);
  const answered = queued.some(
    (other) => other.kind === "input.answer" && other.data.gateId === gateId,
  );
  if (!answered) return undefined;
  const message = `no open gate ${gateId} on run ${runId}: an answer to it is already queued`;
  return refuse("not-found", message);
}

// What `pushInput` needs of a node: its inbox, where an input's large
// payloads go and over what size (§3.7), and its folded runs.
export interface InputNode {
  readonly ports: Pick<StartNode["ports"], "inbox" | "blobs">;
  readonly spill?: SpillOptions;
  readonly states: Pick<RunStates, "state">;
}

// The input as the inbox carries it: its large payloads in the run's blobs,
// `too-large` when it would not fit an event and there is no blob store
// to take them, or `blob-not-held` when it names bytes the run does not
// hold.
// A run erased whole or deleted since it was read: its blob store closed.
async function spilled(
  node: InputNode,
  runId: RunId,
  input: NewInput,
  signal?: AbortSignal,
): Promise<Accepted | "closed"> {
  try {
    const out = await spillOne(node, runId, input, ENVELOPE_BYTES, signal);
    if ("code" in out) return refuse(out.code, out.message);
    return { ok: true, input: out };
  } catch (error) {
    if (error instanceof RunClosedError) return "closed";
    throw error;
  }
}

// Pushes to run `value` what `accept` (`acceptInput`, `answerInput` or
// `cancelInput` over the run's state) makes of a call, or answers why not;
// `principal`, when given, replaces who answered, cancelled or sent a module's
// input. An answer to a gate with an answer already queued is refused, and so
// is an input the inbox refuses, with its Failure, but for a run whose
// inbox or blob store closed since it was read (erased whole or deleted,
// `run-closed`): it is answered as one to a run that is not there.
export async function pushInput(
  node: InputNode,
  value: string,
  accept: (state: RunState) => Accepted,
  options: { principal?: string; signal?: AbortSignal } = {},
): Promise<Accepted> {
  const { principal, signal } = options;
  const found = await findRun(node, value, signal);
  if (!found.ok) return found;
  const { runId } = found;
  // Erased whole, the run keeps nothing but its log: an input to it is
  // answered as one to a run that is not there (§3.7).
  if (found.state.status.erased !== undefined) return noSuchRun(runId);
  const accepted = accept(found.state);
  if (!accepted.ok) return accepted;
  const { inbox, blobs } = node.ports;
  const twice = await answeredAlready(inbox, runId, accepted.input, signal);
  if (twice) return twice;
  const given = stamped(accepted.input, principal);
  const sized = await spilled(node, runId, given, signal);
  if (sized === "closed") return noSuchRun(runId);
  if (!sized.ok) return sized;
  const { input } = sized;
  const pushed = await inbox.push({ runId, input }, signal);
  if (pushed.ok) return { ok: true, input };
  // Refused, the input names its spilled values nowhere (§3.7).
  const put = spilledBy(given, input);
  if (put.length > 0) await blobs?.delete({ runId, ids: put }, signal);
  return pushed.error.code === "run-closed" ? noSuchRun(runId) : pushed;
}

// The blobs `stored` names that `given` did not: the values its spilling
// put, under names never given before.
function spilledBy(given: NewInput, stored: NewInput): string[] {
  const had = new Set(valueEntries(given).map(({ blob }) => blob));
  return valueEntries(stored)
    .map(({ blob }) => blob)
    .filter((blob) => !had.has(blob));
}
